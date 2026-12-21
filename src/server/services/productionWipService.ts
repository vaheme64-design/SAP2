import { createHash, randomUUID } from 'node:crypto';
import {
  ManufacturingOrder as WipManufacturingOrderDto,
  ManufacturingOperation as WipOperationDto,
  WipTransfer as WipTransferDto,
  ProductionActivityLog as WipActivityLogDto,
  WipDashboardMetrics,
  MoReconciliationReport,
  ManufacturingOrderStatus,
  OperationExecutionStatus,
  WipTransferStatus,
} from '../../types/productionWip';
import { ProcessType } from '../../types/inventory';
import { getPrismaClient, isDatabaseUrlConfigured } from '../db/prisma';
import {
  getLocationForProcess,
  manufacturingOrdersStore,
  wipTransfersStore,
  productionLogsStore,
} from '../productionWipEngine';
import { consumeMoReservationsInTx, releaseMoReservationsInTx } from './inventoryLedgerService';
import {
  resolveProcessType,
  parseStepMetaFromRouteNotes,
  type RouteStepExtendedMeta,
} from './engineeringMasterDataService';
import { validateRouteMachineCompatibilityInTx } from './machineCapabilityValidationService';
import { getOrComputeCached } from './apiReadCache';
import { isDbDieCompatExcluded } from '../../utils/factoryLineStandards';
import {
  enforceConwipGateInTx,
  PlanningControlError,
} from './advancedPlanningInventoryService';

let testPrismaOverride: any = null;

export function __setProductionWipPrismaForTests(client: any): void {
  testPrismaOverride = client;
}

function getWipPrisma(): any {
  return testPrismaOverride || getPrismaClient();
}

export function __getProductionWipPrisma(): any {
  return getWipPrisma();
}

export interface WipStageDiagnosticLogEntry {
  timestamp: string;
  level: 'INFO' | 'WARN' | 'ERROR';
  event: string;
  moId?: string;
  moNumber?: string;
  operationId?: string;
  stepNumber?: number;
  details: Record<string, unknown>;
}

const MAX_WIP_DIAGNOSTIC_LOGS = 200;
const wipStageDiagnosticsLog: WipStageDiagnosticLogEntry[] = [];

export function logWipStageDiagnostic(
  level: 'INFO' | 'WARN' | 'ERROR',
  event: string,
  meta: {
    moId?: string;
    moNumber?: string;
    operationId?: string;
    stepNumber?: number;
    details?: Record<string, unknown>;
  },
): void {
  const entry: WipStageDiagnosticLogEntry = {
    timestamp: new Date().toISOString(),
    level,
    event,
    moId: meta.moId,
    moNumber: meta.moNumber,
    operationId: meta.operationId,
    stepNumber: meta.stepNumber,
    details: meta.details || {},
  };
  wipStageDiagnosticsLog.unshift(entry);
  if (wipStageDiagnosticsLog.length > MAX_WIP_DIAGNOSTIC_LOGS) {
    wipStageDiagnosticsLog.length = MAX_WIP_DIAGNOSTIC_LOGS;
  }
  const tag = `[WIP-STAGE-DIAGNOSTIC][${event}]`;
  if (level === 'ERROR') {
    console.error(tag, JSON.stringify(entry));
  } else if (level === 'WARN') {
    console.warn(tag, JSON.stringify(entry));
  } else {
    console.log(tag, JSON.stringify(entry));
  }
}

export function getRecentWipStageDiagnosticLogs(filter?: {
  moId?: string;
  operationId?: string;
  limit?: number;
}): WipStageDiagnosticLogEntry[] {
  const limit = Math.min(Math.max(Number(filter?.limit || 30), 1), 100);
  return wipStageDiagnosticsLog
    .filter(entry => {
      if (filter?.moId && entry.moId !== filter.moId && entry.moNumber !== filter.moId) return false;
      if (filter?.operationId && entry.operationId !== filter.operationId) return false;
      return true;
    })
    .slice(0, limit);
}

/**
 * Computes recoverable OP-1 piece count from posted 261 ISSUE documents or coil issue records
 * that were issued against this MO without crediting OP-1 waitingInputQty / staging StockBalance.
 */
async function computeRecoverableOp1StageQtyInTx(
  tx: any,
  mo: any,
  firstOp: any,
): Promise<{
  recoverableQty: number;
  issuedDocsCount: number;
  issuedDocumentNumbers: string[];
  coilIssuesCount: number;
  totalIssuedWeightKg: number;
  sourceOwnership: string;
  sourceContractId: string | null;
  sourceContractNumber: string | null;
  sourceMaterialLotId: string | null;
  sourcePhysicalCoilId: string | null;
  primaryDocumentId: string | null;
  derivationMethod: string;
}> {
  const part = mo.part;
  const partGrossKg = num(part?.weightGrossKg);
  const partNetKg = num(part?.weightNetKg);
  const unitWeightKg = partGrossKg > 0 ? partGrossKg : partNetKg > 0 ? partNetKg : 0;

  const postedIssueDocs =
    typeof tx.inventoryDocument?.findMany === 'function'
      ? await tx.inventoryDocument.findMany({
          where: {
            documentType: 'ISSUE',
            postingStatus: 'POSTED',
            isReversed: false,
            OR: [
              { referenceNumber: mo.moNumber },
              { referenceNumber: mo.id },
              { transactions: { some: { manufacturingOrderId: mo.id } } },
            ],
          },
          include: {
            lines: {
              include: {
                part: { include: { unit: true } },
              },
            },
          },
          orderBy: { createdAt: 'asc' },
        })
      : [];

  const coilIssues =
    typeof tx.coilIssueReturnRecord?.findMany === 'function'
      ? await tx.coilIssueReturnRecord.findMany({
          where: {
            manufacturingOrderId: mo.id,
            issuedWeightKg: { gt: 0 },
          },
          orderBy: { issuedAt: 'asc' },
        })
      : [];

  let computedPieces = 0;
  let totalIssuedWeightKg = 0;
  let sourceOwnership = 'COMPANY_OWNED';
  let sourceContractId: string | null = null;
  let sourceContractNumber: string | null = null;
  let sourceMaterialLotId: string | null = null;
  let sourcePhysicalCoilId: string | null = null;
  let primaryDocumentId: string | null = null;
  let derivationMethod = 'NONE';

  const activeBom =
    typeof tx.bom?.findFirst === 'function'
      ? await tx.bom.findFirst({
          where: { assemblyPartId: mo.partId, isActive: true },
          include: { items: true },
          orderBy: [{ updatedAt: 'desc' }, { version: 'desc' }],
        })
      : null;

  // Group lines per component partId first so multiple issue docs for the SAME component sum accurately,
  // while DISTINCT BOM components (e.g., sheet + bolt + rivet) take the max parent yield rather than adding up.
  const issuedByPartId = new Map<string, { qty: number; weightKg: number }>();

  for (const doc of postedIssueDocs || []) {
    if (!primaryDocumentId) primaryDocumentId = doc.id;
    for (const line of doc.lines || []) {
      const lineQty = num(line.quantity);
      const lineWeightKg = num(line.weightKg) > 0 ? num(line.weightKg) : line.part?.unit?.code === 'KG' ? lineQty : 0;
      totalIssuedWeightKg = round6(totalIssuedWeightKg + lineWeightKg);
      if (!sourceContractId && line.contractId) sourceContractId = line.contractId;
      if (!sourceContractNumber && line.contractNumber) sourceContractNumber = line.contractNumber;
      if (!sourceMaterialLotId && line.materialLotId) sourceMaterialLotId = line.materialLotId;
      if (!sourcePhysicalCoilId && line.physicalCoilId) sourcePhysicalCoilId = line.physicalCoilId;
      if (line.ownership) sourceOwnership = String(line.ownership);

      const cur = issuedByPartId.get(line.partId) || { qty: 0, weightKg: 0 };
      cur.qty = round6(cur.qty + Math.max(0, lineQty));
      cur.weightKg = round6(cur.weightKg + Math.max(0, lineWeightKg));
      issuedByPartId.set(line.partId, cur);
    }
  }

  let samePartPieces = 0;
  let maxBomComponentPieces = 0;
  let maxWeightDerivedPieces = 0;

  for (const [partIdKey, totals] of issuedByPartId.entries()) {
    if (partIdKey === mo.partId && totals.qty > 0) {
      samePartPieces = round6(samePartPieces + totals.qty);
    } else {
      const bomItem = (activeBom?.items || []).find((bi: any) => bi.componentPartId === partIdKey);
      const bomQtyPerParent = num(bomItem?.quantityPerAssembly ?? bomItem?.quantityPerParent);
      if (bomQtyPerParent > 0 && totals.qty > 0) {
        const bomPieces = Math.floor((totals.qty + 1e-6) / bomQtyPerParent);
        if (bomPieces > maxBomComponentPieces) {
          maxBomComponentPieces = bomPieces;
        }
      }
      if (unitWeightKg > 0 && totals.weightKg > 0) {
        const wPieces = Math.floor((totals.weightKg + 1e-6) / unitWeightKg);
        if (wPieces > maxWeightDerivedPieces) {
          maxWeightDerivedPieces = wPieces;
        }
      }
    }
  }

  const moTargetQty = Math.max(num(firstOp?.plannedQty), num(mo.targetQty));

  if (samePartPieces > 0) {
    computedPieces = samePartPieces;
    derivationMethod = 'SAME_PART_ISSUE_LINE';
  } else if (maxBomComponentPieces > 0 || maxWeightDerivedPieces > 0) {
    const bestDerived = Math.max(maxBomComponentPieces, maxWeightDerivedPieces);
    computedPieces = moTargetQty > 0 ? Math.min(bestDerived, moTargetQty) : bestDerived;
    derivationMethod =
      maxWeightDerivedPieces > maxBomComponentPieces
        ? 'PART_WEIGHT_CONVERSION'
        : 'BOM_RATIO_CONVERSION';
  }

  if (computedPieces <= 0 && (coilIssues || []).length > 0) {
    const coilWeight = round6((coilIssues || []).reduce((sum: number, c: any) => sum + num(c.issuedWeightKg), 0));
    if (coilWeight > 0) {
      totalIssuedWeightKg = Math.max(totalIssuedWeightKg, coilWeight);
      if (!sourcePhysicalCoilId && (coilIssues[0]?.coilId || coilIssues[0]?.physicalCoilId)) {
        sourcePhysicalCoilId = coilIssues[0].coilId || coilIssues[0].physicalCoilId;
      }
      if (unitWeightKg > 0) {
        const rawCoilPieces = Math.floor((coilWeight + 1e-6) / unitWeightKg);
        computedPieces = moTargetQty > 0 ? Math.min(rawCoilPieces, moTargetQty) : rawCoilPieces;
        derivationMethod = 'COIL_ISSUE_WEIGHT_CONVERSION';
      }
    }
  }

  const hasIssuedEvidence = (postedIssueDocs || []).length > 0 || (coilIssues || []).length > 0;
  const opProcessedTotal = round6(
    num(firstOp?.waitingInputQty) +
      num(firstOp?.inProgressQty) +
      num(firstOp?.outputGoodQty) +
      num(firstOp?.outputScrapQty),
  );

  if (computedPieces <= 0 && hasIssuedEvidence && opProcessedTotal <= 0 && moTargetQty > 0) {
    computedPieces = moTargetQty;
    derivationMethod = 'MO_TARGET_FALLBACK_FROM_ISSUED_261';
  }

  // Never recover more than remaining un-loaded balance relative to what was already processed
  const alreadyAccountedQty = Math.max(opProcessedTotal, num(mo.initialInputQty));
  const recoverableQty = hasIssuedEvidence ? Math.max(0, round6(computedPieces - alreadyAccountedQty)) : 0;

  return {
    recoverableQty,
    issuedDocsCount: (postedIssueDocs || []).length,
    issuedDocumentNumbers: (postedIssueDocs || []).map((d: any) => d.documentNumber).filter(Boolean),
    coilIssuesCount: (coilIssues || []).length,
    totalIssuedWeightKg,
    sourceOwnership,
    sourceContractId,
    sourceContractNumber,
    sourceMaterialLotId,
    sourcePhysicalCoilId,
    primaryDocumentId,
    derivationMethod,
  };
}

async function applyOp1StageBalanceRecoveryInTx(
  tx: any,
  args: {
    mo: any;
    firstOp: any;
    recoverableQty: number;
    totalIssuedWeightKg: number;
    sourceOwnership: string;
    sourceContractId: string | null;
    sourceContractNumber: string | null;
    sourceMaterialLotId: string | null;
    sourcePhysicalCoilId: string | null;
    primaryDocumentId: string | null;
    derivationMethod: string;
    requestedUserId?: string;
    reason: string;
  },
) {
  const {
    mo,
    firstOp,
    recoverableQty,
    totalIssuedWeightKg,
    sourceOwnership,
    sourceContractId,
    sourceContractNumber,
    sourceMaterialLotId,
    sourcePhysicalCoilId,
    primaryDocumentId,
    derivationMethod,
    requestedUserId,
    reason,
  } = args;

  if (recoverableQty <= 0) return null;

  const now = new Date();
  const postingUser = await resolvePostingUser(tx, requestedUserId);
  const destLoc = await resolveOperationStagingLocationInTx(tx, firstOp);
  if (!destLoc) {
    throw new WipServiceError('موقعیت انبار پای کار عملیات اول برای همگام‌سازی یافت نشد.', 400);
  }

  const part = mo.part;
  const unitWeightKg = num(part?.weightNetKg) > 0 ? num(part?.weightNetKg) : num(part?.weightGrossKg);
  const creditWeightKg =
    totalIssuedWeightKg > 0 ? totalIssuedWeightKg : round6(recoverableQty * (unitWeightKg > 0 ? unitWeightKg : 0));

  const destAfter = await adjustStockBalance(tx, {
    partId: part.id,
    warehouseId: destLoc.warehouseId,
    locationId: destLoc.id,
    materialLotId: sourceMaterialLotId,
    physicalCoilId: sourcePhysicalCoilId,
    ownership: sourceOwnership || 'COMPANY_OWNED',
    contractId: sourceContractId,
    contractNumber: sourceContractNumber,
    qualityStatus: 'AVAILABLE',
    quantity: recoverableQty,
    weightKg: creditWeightKg,
    direction: 1,
    now,
  });

  await tx.inventoryTransaction.create({
    data: {
      transactionNumber: `TRX-OP1-REC-${mo.moNumber}-${randomUUID().slice(0, 6).toUpperCase()}`,
      documentId: primaryDocumentId || undefined,
      partId: part.id,
      materialLotId: sourceMaterialLotId,
      physicalCoilId: sourcePhysicalCoilId,
      productionOperationId: firstOp.id,
      warehouseId: destLoc.warehouseId,
      locationId: destLoc.id,
      transactionType: 'INBOUND',
      quantity: recoverableQty,
      quantitySigned: recoverableQty,
      unitId: part.unitId,
      weightKg: creditWeightKg,
      weightKgSigned: creditWeightKg,
      ownership: sourceOwnership || 'COMPANY_OWNED',
      contractId: sourceContractId,
      contractNumber: sourceContractNumber,
      qualityStatus: 'AVAILABLE',
      balanceAfter: destAfter.quantityAfter,
      balanceKgAfter: destAfter.weightAfter,
      transactionDate: now,
      postingStatus: 'POSTED',
      createdByUserId: postingUser.id,
      manufacturingOrderId: mo.id,
    },
  });

  await tx.productionOperation.update({
    where: { id: firstOp.id },
    data: {
      waitingInputQty: { increment: recoverableQty },
      status: firstOp.status === 'PENDING' ? 'READY' : firstOp.status,
      lastActivityAt: now,
      version: { increment: 1 },
    },
  });

  await tx.manufacturingOrder.update({
    where: { id: mo.id },
    data: {
      initialInputQty: { increment: recoverableQty },
      status: mo.status === 'PLANNED' ? 'RELEASED' : mo.status,
      version: { increment: 1 },
    },
  });

  await tx.productionActivityLog.create({
    data: {
      manufacturingOrderId: mo.id,
      moNumber: mo.moNumber,
      partId: part.id,
      productionOperationId: firstOp.id,
      stepNumber: firstOp.stepNumber,
      stepName: firstOp.stepName || firstOp.operation?.name || '',
      activityType: 'INPUT_LOAD',
      quantity: recoverableQty,
      operatorName: postingUser.fullName || 'سیستم همگام‌سازی WIP',
      notes: `همگام‌سازی خودکار موجودی مرحله اول از حواله‌های ۲۶۱ ثبت‌شده (${derivationMethod}): ${reason}`,
      timestamp: now,
    },
  });

  logWipStageDiagnostic('INFO', 'OP1_STAGE_BALANCE_RECONCILED', {
    moId: mo.id,
    moNumber: mo.moNumber,
    operationId: firstOp.id,
    stepNumber: firstOp.stepNumber,
    details: {
      recoverableQty,
      creditWeightKg,
      derivationMethod,
      stagingLocationCode: destLoc.code,
      reason,
    },
  });

  return {
    reconciledQty: recoverableQty,
    stagingLocationCode: destLoc.code,
    derivationMethod,
  };
}

export async function isOperationPausedInTx(tx: any, productionOperationId: string): Promise<boolean> {
  if (!productionOperationId || typeof tx?.productionActivityLog?.findMany !== 'function') {
    return false;
  }
  const logs = await tx.productionActivityLog.findMany({
    where: { productionOperationId },
    orderBy: [{ timestamp: 'desc' }],
  });
  if (!Array.isArray(logs) || logs.length === 0) return false;
  const lifecycle = logs.filter((l: any) =>
    ['OP_START', 'OP_PAUSE', 'OP_RESUME', 'OP_COMPLETE'].includes(String(l.activityType || '')),
  );
  if (lifecycle.length === 0) return false;
  lifecycle.sort((a: any, b: any) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime());
  return lifecycle[0]?.activityType === 'OP_PAUSE';
}

export async function assertMachineEligibleForOpInTx(
  tx: any,
  args: { machine: any; op: any; part?: any; strictIfCapabilitiesSeeded?: boolean },
): Promise<void> {
  const { machine, op, part } = args;
  if (!machine || !machine.active || machine.status !== 'ACTIVE') {
    throw new WipServiceError('ماشین انتخاب‌شده معتبر یا در وضعیت فعال (ACTIVE) نیست.', 409);
  }

  let die: any = op.plannedDie || null;
  if (!die && op.plannedDieId && typeof tx?.die?.findUnique === 'function') {
    die = await tx.die.findUnique({ where: { id: op.plannedDieId } });
  }
  const requiredTonnage = Math.max(
    num(op.routeOperation?.requiredTonnage),
    num(die?.tonnageRequired),
  );
  const machineTonnage = num(machine.tonnageCapacity);

  const resolvedStepProcessType = resolveProcessType({
    processType: op.operation?.processType || op.routeOperation?.operation?.processType,
    name: op.stepName || op.routeOperation?.stepName || op.operation?.name,
    code: op.stepCode || op.routeOperation?.stepCode || op.operation?.code,
  });
  const opProcessTypes = new Set<string>(
    [
      op.operation?.processType,
      op.routeOperation?.operation?.processType,
      resolvedStepProcessType,
    ].filter(Boolean) as string[],
  );

  // If the stepName clearly indicates a different processType than an accidentally code-matched master operation
  // (e.g. stepCode="OP-20" with stepName="برش سایز کوچکتر با گیوتین" -> SHEARING), prioritize the stepName processType.
  const nameInferredProcessType = resolveProcessType({
    name: op.stepName || op.routeOperation?.stepName || '',
  });
  if (nameInferredProcessType) {
    opProcessTypes.add(nameInferredProcessType);
  }

  const isPlannedMachineForThisOp =
    Boolean(op.plannedMachineId && machine.id === op.plannedMachineId) ||
    Boolean(op.routeOperation?.machineId && machine.id === op.routeOperation.machineId);

  if (typeof tx?.machineCapability?.findMany === 'function') {
    const allCaps = await tx.machineCapability.findMany({});
    if (Array.isArray(allCaps) && allCaps.length > 0) {
      const machineCaps = await tx.machineCapability.findMany({
        where: { machineId: machine.id },
        include: { operation: true },
      });
      let matchingCap = (machineCaps || []).find(
        (c: any) =>
          c.operationId === op.operationId ||
          (c.operation?.processType && opProcessTypes.has(String(c.operation.processType))),
      );

      // Fallback to machineType natural process compatibility or explicit planned machine on route
      if (!matchingCap) {
        const mType = String(machine.machineType || '').toUpperCase();
        const naturalTypes = new Set<string>();
        if (mType === 'SHEARING_MACHINE') naturalTypes.add('SHEARING');
        if (mType === 'PRESS_BRAKE') {
          naturalTypes.add('BENDING');
          naturalTypes.add('PUNCH_FORM');
          naturalTypes.add('BLANKING');
        }
        if (mType === 'MECHANICAL_PRESS' || mType === 'HYDRAULIC_PRESS') {
          naturalTypes.add('BLANKING');
          naturalTypes.add('DRAWING');
          naturalTypes.add('PUNCH_FORM');
          naturalTypes.add('BENDING');
          naturalTypes.add('TRIMMING');
        }
        if (mType === 'SPOT_WELDER') naturalTypes.add('SPOT_WELD');
        if (mType === 'CO2_WELDING_CELL') naturalTypes.add('CO2_WELD');
        if (mType === 'PAINT_LINE') naturalTypes.add('PAINT');
        if (mType === 'ASSEMBLY_BENCH') naturalTypes.add('ASSEMBLY');

        const matchesNaturalType = [...opProcessTypes].some(pt => naturalTypes.has(pt));
        if (isPlannedMachineForThisOp || matchesNaturalType) {
          matchingCap = machineCaps[0] || {
            machineId: machine.id,
            operationId: op.operationId,
            maxTonnage: machine.tonnageCapacity ?? null,
            minThicknessMm: null,
            maxThicknessMm: null,
          };
        }
      }

      if (!matchingCap) {
        throw new WipServiceError(
          `ماشین ${machine.code || machine.name} قابلیت فنی انجام عملیات ${op.stepCode || op.operation?.code || ''} را ندارد.`,
          400,
        );
      }
      const capMaxTonnage = matchingCap.maxTonnage != null ? num(matchingCap.maxTonnage) : null;
      if (
        requiredTonnage > 0 &&
        ((machineTonnage > 0 && machineTonnage < requiredTonnage) ||
          (capMaxTonnage !== null && capMaxTonnage > 0 && capMaxTonnage < requiredTonnage))
      ) {
        throw new WipServiceError(
          `تناژ ماشین ${machine.code || machine.name} (${machineTonnage} تن) کمتر از تناژ مورد نیاز عملیات (${requiredTonnage} تن) است.`,
          400,
        );
      }
      const thicknessMm = part?.thicknessMm != null ? num(part.thicknessMm) : null;
      if (thicknessMm != null) {
        if (
          (matchingCap.minThicknessMm != null && thicknessMm < num(matchingCap.minThicknessMm)) ||
          (matchingCap.maxThicknessMm != null && thicknessMm > num(matchingCap.maxThicknessMm))
        ) {
          throw new WipServiceError(
            `ضخامت قطعه (${thicknessMm} mm) خارج از محدوده مجاز ماشین ${machine.code || machine.name} است.`,
            400,
          );
        }
      }
    }
  } else if (requiredTonnage > 0 && machineTonnage > 0 && machineTonnage < requiredTonnage) {
    throw new WipServiceError(
      `تناژ ماشین ${machine.code || machine.name} (${machineTonnage} تن) کمتر از تناژ مورد نیاز عملیات (${requiredTonnage} تن) است.`,
      400,
    );
  }

  if (op.plannedDieId && typeof tx?.machineDieCompatibility?.findMany === 'function') {
    const dieCompats = await tx.machineDieCompatibility.findMany({
      where: { dieId: op.plannedDieId },
    });
    if (Array.isArray(dieCompats) && dieCompats.length > 0) {
      // Real factory rule: Any press with tonnage >= requiredTonnage is eligible as a substitute
      // UNLESS an expert explicitly excluded this machine for this die (`setupDifficulty = 'EXCLUDED'`).
      const explicitlyExcluded = dieCompats.some(
        (dc: any) => dc.machineId === machine.id && isDbDieCompatExcluded(dc),
      );
      if (explicitlyExcluded) {
        throw new WipServiceError(
          `قالب ${die?.code || op.plannedDieId} توسط کارشناس برای ماشین ${machine.code || machine.name} غیرمجاز (مستثنی) اعلام شده است.`,
          400,
        );
      }
    }
  }
}

export class WipServiceError extends Error {
  statusCode: number;
  conflict: boolean;

  constructor(message: string, statusCode = 400, conflict = false) {
    super(message);
    this.name = 'WipServiceError';
    this.statusCode = statusCode;
    this.conflict = conflict;
  }
}

function wrapWipTxError(err: unknown): never {
  if (err instanceof WipServiceError) throw err;
  if (err instanceof PlanningControlError) {
    throw new WipServiceError(err.message, err.statusCode, err.statusCode === 409);
  }
  const code = String((err as any)?.code || '');
  if (code === 'P2034' || code === 'P2002') {
    throw new WipServiceError(
      'تداخل هم‌زمانی در تراکنش پایگاه داده رخ داد؛ لطفاً اطلاعات را تازه‌سازی و دوباره تلاش کنید.',
      409,
      true,
    );
  }
  throw err instanceof Error ? err : new Error(String(err));
}

const num = (v: unknown): number => {
  const n = Number(v ?? 0);
  return Number.isFinite(n) ? n : 0;
};

const round6 = (v: number): number => Math.round(v * 1_000_000) / 1_000_000;

const MICRO_SCALE = 1_000_000n;

function toMicro(v: unknown): bigint {
  const n = Number(v ?? 0);
  if (!Number.isFinite(n)) return 0n;
  return BigInt(Math.round(n * 1_000_000));
}

function fromMicro(m: bigint): number {
  return Number(m) / 1_000_000;
}

/**
 * Exact BigInt micro-unit multiplication: (qtyMicro * ratioMicro) / 1_000_000
 * Prevents float drift for both expansion (1 strip -> 4 blanks) and consolidation (2 sub -> 1 assy).
 */
export function applyTransformationRatio(qty: number, ratio: number): number {
  const qtyMicro = toMicro(qty);
  const ratioMicro = toMicro(ratio);
  if (qtyMicro <= 0n || ratioMicro <= 0n) return 0;
  const prod = qtyMicro * ratioMicro;
  const rounded = (prod + MICRO_SCALE / 2n) / MICRO_SCALE;
  return fromMicro(rounded);
}

/**
 * Computes physical weight (kg) respecting UnitOfMeasure:
 * - If unit code is KG -> quantity is already kg.
 * - If unit code is TON -> quantity * 1000.
 * - Otherwise uses weightNetKg (or weightGrossKg fallback) when positive.
 */
export function computePartMovementWeightKg(
  part: { unit?: { code?: string | null } | null; weightNetKg?: unknown; weightGrossKg?: unknown },
  qty: number,
  preferGross = false,
): number {
  if (!Number.isFinite(qty) || qty <= 0) return 0;
  const unitCode = String(part?.unit?.code || '').trim().toUpperCase();
  if (unitCode === 'KG') return round6(qty);
  if (unitCode === 'TON' || unitCode === 'T') return round6(qty * 1000);
  const net = num(part?.weightNetKg);
  const gross = num(part?.weightGrossKg);
  const unitWt = preferGross ? (gross > 0 ? gross : net) : (net > 0 ? net : gross);
  return unitWt > 0 ? round6(qty * unitWt) : 0;
}

export interface StageTransformationPlan {
  inputPart: any;
  outputPart: any;
  ratio: number;
  isTransformed: boolean;
  isPartIdentityChanged: boolean;
}

async function resolveStageTransformationPlanInTx(
  tx: any,
  mo: any,
  op: any,
): Promise<StageTransformationPlan> {
  const basePart = mo.part;
  const rawInputId = op.inputPartId ? String(op.inputPartId) : null;
  const rawOutputId = op.outputPartId ? String(op.outputPartId) : null;
  const rawRatio = op.transformationRatio != null ? num(op.transformationRatio) : null;
  const ratio = rawRatio != null && rawRatio > 0 ? round6(rawRatio) : 1;

  let inputPart = basePart;
  if (rawInputId && rawInputId !== basePart.id) {
    inputPart = op.inputPart && op.inputPart.id === rawInputId
      ? op.inputPart
      : await tx.part.findUnique({ where: { id: rawInputId }, include: { unit: true } });
    if (!inputPart) {
      throw new WipServiceError(
        `قطعه ورودی تعریف‌شده در مرحله ${op.stepNumber} یافت نشد.`,
        404,
      );
    }
  }

  let outputPart = basePart;
  if (rawOutputId && rawOutputId !== basePart.id) {
    outputPart = op.outputPart && op.outputPart.id === rawOutputId
      ? op.outputPart
      : await tx.part.findUnique({ where: { id: rawOutputId }, include: { unit: true } });
    if (!outputPart) {
      throw new WipServiceError(
        `قطعه خروجی تعریف‌شده در مرحله ${op.stepNumber} یافت نشد.`,
        404,
      );
    }
  }

  const isPartIdentityChanged = inputPart.id !== outputPart.id || inputPart.id !== basePart.id || outputPart.id !== basePart.id;
  const isTransformed = isPartIdentityChanged || Math.abs(ratio - 1) > 1e-6;

  return {
    inputPart,
    outputPart,
    ratio,
    isTransformed,
    isPartIdentityChanged,
  };
}

function assertMoMutable(mo: { status: string; moNumber?: string }): void {
  if (mo.status === 'CANCELLED' || mo.status === 'CLOSED') {
    throw new WipServiceError(
      `دستور تولید «${mo.moNumber || ''}» در وضعیت ${mo.status} قرار دارد و قابل تغییر نیست.`,
      409,
    );
  }
}

function buildStockKey(row: {
  partId: string;
  warehouseId: string;
  locationId?: string | null;
  materialLotId?: string | null;
  physicalCoilId?: string | null;
  ownership?: string | null;
  contractId?: string | null;
  qualityStatus?: string | null;
}): string {
  return [
    row.partId,
    row.warehouseId,
    row.locationId ?? '',
    row.materialLotId ?? '',
    row.physicalCoilId ?? '',
    row.ownership ?? 'COMPANY_OWNED',
    row.contractId ?? '',
    row.qualityStatus ?? 'AVAILABLE',
  ].join('::');
}

function mapMoStatusToDto(status: string): ManufacturingOrderStatus {
  if (status === 'PLANNED' || status === 'RELEASED' || status === 'IN_PROGRESS' || status === 'COMPLETED' || status === 'CANCELLED') {
    return status;
  }
  if (status === 'CLOSED') return 'COMPLETED';
  if (status === 'SUSPENDED') return 'IN_PROGRESS';
  return 'RELEASED';
}

function mapOpStatusToDto(status: string): OperationExecutionStatus {
  if (status === 'PENDING' || status === 'READY' || status === 'IN_PROGRESS' || status === 'COMPLETED') {
    return status;
  }
  if (status === 'SKIPPED') return 'COMPLETED';
  return 'PENDING';
}

function mapTransferStatusToDto(status: string): WipTransferStatus {
  if (status === 'DISPATCHED') return 'PENDING_APPROVAL';
  if (status === 'RECEIVED') return 'APPROVED';
  if (status === 'AUTO_TRANSFERRED') return 'AUTO_TRANSFERRED';
  return 'REJECTED';
}

export function mapScrapReasonEnum(text?: string | null):
  | 'TEAR_CRACK'
  | 'WRINKLING'
  | 'DIMENSIONAL_OUT_OF_SPEC'
  | 'BURR_HIGH'
  | 'SURFACE_SCRATCH'
  | 'MATERIAL_DEFECT'
  | 'SETUP_SCRAP'
  | 'MACHINE_MALFUNCTION'
  | 'OTHER' {
  if (!text) return 'OTHER';
  const upper = text.trim().toUpperCase();
  const direct = [
    'TEAR_CRACK',
    'WRINKLING',
    'DIMENSIONAL_OUT_OF_SPEC',
    'BURR_HIGH',
    'SURFACE_SCRATCH',
    'MATERIAL_DEFECT',
    'SETUP_SCRAP',
    'MACHINE_MALFUNCTION',
    'OTHER',
  ] as const;
  if ((direct as readonly string[]).includes(upper)) {
    return upper as (typeof direct)[number];
  }
  const lower = text.trim();
  if (/پارگی|ترک|شکست|tear|crack/i.test(lower)) return 'TEAR_CRACK';
  if (/چروک|تاب|wrinkl/i.test(lower)) return 'WRINKLING';
  if (/تلرانس|ابعاد|اندازه|dimension|spec/i.test(lower)) return 'DIMENSIONAL_OUT_OF_SPEC';
  if (/پلیسه|تیز|burr/i.test(lower)) return 'BURR_HIGH';
  if (/خط|خش|زدگی|سطح|scratch|surface/i.test(lower)) return 'SURFACE_SCRATCH';
  if (/متریال|ورق|فولاد|متالورژ|defect/i.test(lower)) return 'MATERIAL_DEFECT';
  if (/ستاپ|تنظیم|راه‌اندازی|setup/i.test(lower)) return 'SETUP_SCRAP';
  if (/پرس|دستگاه|ماشین|فشار|روغن|machine|malfunction/i.test(lower)) return 'MACHINE_MALFUNCTION';
  return 'OTHER';
}

export function mapRelationalMoToWipDto(
  moRow: any,
  activeBomByPartId?: Map<string, string>,
): WipManufacturingOrderDto & { version: number } {
  const opsSorted = [...(moRow.operations || [])].sort(
    (a: any, b: any) => (a.sequence ?? a.stepNumber) - (b.sequence ?? b.stepNumber) || a.stepNumber - b.stepNumber,
  );
  const operations: (WipOperationDto & { version: number })[] = opsSorted.map((op: any, idx: number) => {
    const processType = (op.operation?.processType || 'PUNCH_FORM') as ProcessType;
    const rawLocation =
      op.warehouseLocationCode ||
      op.location?.code ||
      getLocationForProcess(processType, op.stepNumber);
    const warehouseLocation =
      processType === 'ASSEMBLY' && rawLocation === 'LOC-FIN-P1' ? 'LOC-ASY-IN' : rawLocation;
    const activeAssignment = Array.isArray(op.assignments)
      ? op.assignments.find((a: any) => a.status !== 'CANCELLED') || op.assignments[0]
      : null;
    const resolvedMachine = activeAssignment?.machine || op.plannedMachine;
    const resolvedShift = activeAssignment?.shift;
    const scheduledStartIso = op.startDate
      ? toIsoSafe(op.startDate).slice(0, 10)
      : activeAssignment?.assignedDate
      ? toIsoSafe(activeAssignment.assignedDate).slice(0, 10)
      : toIsoSafe(moRow.scheduledStartDate || moRow.createdAt).slice(0, 10);
    const scheduledEndIso = op.endDate
      ? toIsoSafe(op.endDate).slice(0, 10)
      : toIsoSafe(moRow.scheduledEndDate || moRow.scheduledStartDate || moRow.createdAt).slice(0, 10);
    const assignedDateIso = activeAssignment?.assignedDate
      ? toIsoSafe(activeAssignment.assignedDate).slice(0, 10)
      : scheduledStartIso;
    const mappedOpStatus = mapOpStatusToDto(op.status);
    const todayDateKey = new Date().toISOString().slice(0, 10);
    const remainingForCarryover = Math.max(0, num(op.plannedQty || moRow.targetQty) - num(op.outputGoodQty));
    const isCarryover =
      mappedOpStatus !== 'COMPLETED' &&
      remainingForCarryover > 0 &&
      scheduledStartIso < todayDateKey;
    const carryoverDays = isCarryover
      ? Math.max(
          1,
          Math.floor(
            (new Date(`${todayDateKey}T00:00:00Z`).getTime() -
              new Date(`${scheduledStartIso}T00:00:00Z`).getTime()) /
              86400_000,
          ),
        )
      : 0;

    return {
      id: op.id,
      moId: moRow.id,
      moNumber: moRow.moNumber,
      stepNumber: op.stepNumber,
      stepCode: op.stepCode || op.operation?.code || `OP${op.stepNumber}`,
      stepName: op.stepName || op.operation?.name || `مرحله ${op.stepNumber}`,
      processType,
      sequence: op.sequence || idx + 1,
      machineId: activeAssignment?.machineId || op.plannedMachineId || undefined,
      machineCode: resolvedMachine?.code || undefined,
      machineName: resolvedMachine?.name || undefined,
      shiftId: activeAssignment?.shiftId || undefined,
      shiftName: resolvedShift?.name || undefined,
      dieMoldId: op.plannedDieId || undefined,
      dieMoldName: op.plannedDie?.name || undefined,
      warehouseLocation,
      status: mappedOpStatus,
      waitingInputQty: num(op.waitingInputQty),
      inProgressQty: num(op.inProgressQty),
      goodOutputQty: num(op.outputGoodQty),
      scrapQty: num(op.outputScrapQty),
      reworkQty: num(op.outputReworkQty),
      rejectedQty: num(op.outputRejectedQty),
      readyForTransferQty: num(op.readyForTransferQty),
      transferredQty: num(op.transferredQty),
      plannedQty: num(op.plannedQty) > 0 ? num(op.plannedQty) : num(moRow.targetQty),
      moTargetQuantity: num(moRow.targetQty),
      standardCycleTimeSec: Number(op.standardCycleTimeSec || 0),
      scrapNormPercent: num(op.scrapNormPercent),
      startDate: scheduledStartIso,
      endDate: scheduledEndIso,
      assignedDate: assignedDateIso,
      carryoverDays,
      isCarryover,
      inputPartId: op.inputPartId || null,
      inputPartCode: op.inputPart?.partNumber || null,
      inputPartName: op.inputPart?.name || null,
      outputPartId: op.outputPartId || null,
      outputPartCode: op.outputPart?.partNumber || null,
      outputPartName: op.outputPart?.name || null,
      transformationRatio:
        op.transformationRatio != null && num(op.transformationRatio) > 0
          ? num(op.transformationRatio)
          : null,
      lastActivityAt: toIsoSafe(op.lastActivityAt || op.updatedAt || moRow.updatedAt || op.createdAt),
      createdAt: toIsoSafe(op.createdAt || moRow.createdAt),
      version: Number(op.version ?? 1),
    };
  });

  const rawCirs = Array.isArray(moRow.coilIssueReturnRecords) ? moRow.coilIssueReturnRecords : [];
  let totalIssuedMaterialKg = 0;
  let totalConsumedMaterialKg = 0;
  let totalOutstandingMaterialKg = 0;
  let issuedMaterialCode = '';
  let issuedMaterialName = '';
  const coilIssueRecords = rawCirs.map((rec: any) => {
    const issuedKg = num(rec.issuedWeightKg);
    const consumedKg = num(rec.consumedWeightKg);
    const returnedKg = num(rec.returnedWeightKg);
    const outstandingKg = num(rec.outstandingWeightKg);
    totalIssuedMaterialKg += issuedKg;
    totalConsumedMaterialKg += consumedKg;
    totalOutstandingMaterialKg += outstandingKg;
    const pCode = rec.coil?.part?.partNumber || rec.part?.partNumber || '';
    const pName = rec.coil?.part?.name || rec.part?.name || '';
    if (!issuedMaterialCode && pCode) issuedMaterialCode = pCode;
    if (!issuedMaterialName && pName) issuedMaterialName = pName;
    return {
      id: rec.id,
      documentNumber: rec.documentNumber || rec.recordNumber || '',
      recordNumber: rec.documentNumber || rec.recordNumber || '',
      coilId: rec.coilId,
      coilCode: rec.coil?.coilId || rec.coil?.coilPackNumber || '',
      coilPackNumber: rec.coil?.coilPackNumber || rec.coil?.coilId || '',
      partId: rec.coil?.partId || rec.partId || '',
      partCode: pCode,
      partName: pName,
      manufacturingOrderId: moRow.id,
      moNumber: moRow.moNumber,
      productionOperationId: rec.productionOperationId || null,
      operationStep: rec.productionOperation?.stepNumber,
      inventoryDocumentId: rec.inventoryDocumentId || null,
      contractId: rec.contractId || null,
      issuedWeightKg: issuedKg,
      consumedWeightKg: consumedKg,
      returnedWeightKg: returnedKg,
      outstandingWeightKg: outstandingKg,
      varianceWeightKg: num(rec.varianceWeightKg),
      status: rec.status || 'ISSUED_TO_LINE',
      issuedAt: toIsoSafe(rec.issuedAt || rec.createdAt),
      returnedAt: rec.returnedAt ? toIsoSafe(rec.returnedAt) : undefined,
      notes: rec.notes || undefined,
    };
  });

  const todayIso = new Date().toISOString().slice(0, 10);
  const rawStartValid =
    Boolean(moRow.scheduledStartDate) && !Number.isNaN(new Date(moRow.scheduledStartDate).getTime());
  const rawEndValid =
    Boolean(moRow.scheduledEndDate) && !Number.isNaN(new Date(moRow.scheduledEndDate).getTime());
  const startDateIso = toIsoSafe(moRow.scheduledStartDate || moRow.createdAt).slice(0, 10);
  const dueDateIso = toIsoSafe(moRow.scheduledEndDate || moRow.scheduledStartDate || moRow.createdAt).slice(0, 10);

  const targetQuantity = num(moRow.targetQty);
  const initialInputQuantity = num(moRow.initialInputQty);
  const completedQuantity = num(moRow.completedQty);

  const hasAnyExecutionActivity =
    Boolean(moRow.actualStartDate) ||
    completedQuantity > 0 ||
    operations.some(
      op =>
        op.inProgressQty > 0 ||
        op.goodOutputQty > 0 ||
        op.scrapQty > 0 ||
        op.reworkQty > 0 ||
        op.rejectedQty > 0 ||
        op.readyForTransferQty > 0 ||
        op.transferredQty > 0,
    );
  const hasAnyMaterialLoaded =
    initialInputQuantity > 0 ||
    totalIssuedMaterialKg > 0 ||
    operations.some(op => op.waitingInputQty > 0);

  // Derive accurate effective MO status respecting order dates and real production progress
  const rawMappedStatus = mapMoStatusToDto(moRow.status);
  let effectiveStatus: ManufacturingOrderStatus = rawMappedStatus;
  if (rawMappedStatus !== 'CANCELLED') {
    if (rawMappedStatus === 'COMPLETED' || (targetQuantity > 0 && completedQuantity >= targetQuantity)) {
      effectiveStatus = 'COMPLETED';
    } else if (hasAnyExecutionActivity) {
      // Never falsely flag an order with real production/in-progress work as PLANNED
      effectiveStatus = 'IN_PROGRESS';
    } else if (rawStartValid && startDateIso > todayIso && !hasAnyMaterialLoaded) {
      // Future-scheduled order with no material loaded yet is genuinely PLANNED
      effectiveStatus = 'PLANNED';
    } else if (rawMappedStatus === 'PLANNED' && (!rawStartValid || startDateIso <= todayIso) && hasAnyMaterialLoaded) {
      // Material already loaded and scheduled start reached -> RELEASED, not stuck in PLANNED
      effectiveStatus = 'RELEASED';
    }
  }

  const resolvedBomId = moRow.bomId || activeBomByPartId?.get(moRow.partId) || undefined;
  const hasBom = Boolean(resolvedBomId);
  const cycleValidationIssues: string[] = [];
  if (!moRow.partId || !moRow.part?.partNumber) {
    cycleValidationIssues.push('قطعه مرتبط با دستور کار در پایگاه داده یافت نشد');
  }
  if (!hasBom && activeBomByPartId) {
    cycleValidationIssues.push('فاقد ساختار درخت محصول (BOM) فعال');
  }
  if (operations.length === 0) {
    cycleValidationIssues.push('فاقد مسیر عملیات و چرخه تولید (Routing Operations)');
  }
  if (targetQuantity <= 0) {
    cycleValidationIssues.push('تعداد هدف دستور تولید نامعتبر (صفر یا منفی) است');
  }
  if (!rawStartValid || !rawEndValid || startDateIso > dueDateIso) {
    cycleValidationIssues.push('بازه تاریخ شروع و پایان دستور تولید نامعتبر است');
  }
  const hasValidCycle =
    Boolean(moRow.partId && moRow.part?.partNumber) &&
    operations.length > 0 &&
    targetQuantity > 0 &&
    rawStartValid &&
    rawEndValid &&
    startDateIso <= dueDateIso;

  const isFutureScheduled =
    effectiveStatus !== 'COMPLETED' &&
    effectiveStatus !== 'CANCELLED' &&
    rawStartValid &&
    startDateIso > todayIso;
  const isOverdue =
    effectiveStatus !== 'COMPLETED' &&
    effectiveStatus !== 'CANCELLED' &&
    rawEndValid &&
    dueDateIso < todayIso;

  return {
    id: moRow.id,
    moNumber: moRow.moNumber,
    partId: moRow.partId,
    partCode: moRow.part?.partNumber || '',
    partName: moRow.part?.name || '',
    targetQuantity,
    initialInputQuantity,
    completedQuantity,
    totalScrapQuantity: num(moRow.scrapQty),
    totalReworkQuantity: num(moRow.totalReworkQty),
    totalRejectedQuantity: num(moRow.totalRejectedQty),
    totalIssuedMaterialKg: Number(totalIssuedMaterialKg.toFixed(3)),
    totalConsumedMaterialKg: Number(totalConsumedMaterialKg.toFixed(3)),
    totalOutstandingMaterialKg: Number(totalOutstandingMaterialKg.toFixed(3)),
    issuedMaterialCode: issuedMaterialCode || undefined,
    issuedMaterialName: issuedMaterialName || undefined,
    coilIssueRecords,
    routingId: moRow.routeId,
    routingVersion: moRow.route?.version || 'V1.0',
    parentMoId: moRow.parentMoId || undefined,
    parentMoNumber: moRow.parentMo?.moNumber || undefined,
    bomId: resolvedBomId,
    hasBom,
    hasValidCycle,
    cycleValidationIssues,
    isFutureScheduled,
    isOverdue,
    planId: moRow.planId || null,
    planNumber: moRow.plan?.planNumber || null,
    planTitle: moRow.plan?.title || null,
    planLineId: moRow.planLineId || null,
    planSource: moRow.planId ? 'MPS_PLAN' : 'STANDALONE_MO',
    status: effectiveStatus,
    startDate: startDateIso,
    dueDate: dueDateIso,
    actualStartDate: moRow.actualStartDate ? toIsoSafe(moRow.actualStartDate).slice(0, 10) : null,
    actualEndDate: moRow.actualEndDate ? toIsoSafe(moRow.actualEndDate).slice(0, 10) : null,
    closedAt: moRow.closedAt ? toIsoSafe(moRow.closedAt) : undefined,
    operations,
    notes: moRow.notes || undefined,
    createdBy: moRow.createdByName || 'مدیر برنامه‌ریزی تولید',
    createdAt: toIsoSafe(moRow.createdAt),
    updatedAt: toIsoSafe(moRow.updatedAt || moRow.createdAt),
    version: Number(moRow.version ?? 1),
  };
}

function toIsoSafe(val: unknown, fallback: Date = new Date()): string {
  if (val instanceof Date) {
    return Number.isNaN(val.getTime()) ? fallback.toISOString() : val.toISOString();
  }
  if (typeof val === 'string' && val.trim()) {
    const parsed = new Date(val);
    return Number.isNaN(parsed.getTime()) ? fallback.toISOString() : parsed.toISOString();
  }
  if (typeof val === 'number' && Number.isFinite(val)) {
    const parsed = new Date(val);
    return Number.isNaN(parsed.getTime()) ? fallback.toISOString() : parsed.toISOString();
  }
  return fallback.toISOString();
}

export function mapRelationalTransferToDto(trRow: any): WipTransferDto & { version: number } {
  return {
    id: trRow.id,
    transferNumber: trRow.transferNumber,
    moId: trRow.manufacturingOrderId,
    moNumber: trRow.manufacturingOrder?.moNumber || '',
    partId: trRow.partId,
    partCode: trRow.part?.partNumber || '',
    partName: trRow.part?.name || '',
    fromOperationId: trRow.fromStageOperationId || '',
    fromStepNumber: Number(trRow.fromStepNumber || 0),
    fromStepName: trRow.fromStepName || trRow.fromWarehouse?.name || '',
    fromLocation: trRow.fromLocationCode || trRow.fromLocation?.code || trRow.fromWarehouse?.code || '',
    toOperationId: trRow.toStageOperationId || 'STORE-FINISHED',
    toStepNumber: Number(trRow.toStepNumber || 999),
    toStepName: trRow.toStepName || trRow.toWarehouse?.name || 'انبار محصول نهایی',
    toLocation: trRow.toLocationCode || trRow.toLocation?.code || trRow.toWarehouse?.code || '',
    quantity: num(trRow.quantity),
    status: mapTransferStatusToDto(trRow.status),
    dispatchedBy: trRow.dispatchedByName || 'سرپرست تولید',
    dispatchedAt: toIsoSafe(trRow.dispatchedAt),
    receivedBy: trRow.receivedByName || undefined,
    receivedAt: trRow.receivedAt ? toIsoSafe(trRow.receivedAt) : undefined,
    rejectionReason: trRow.rejectionReason || undefined,
    notes: trRow.notes || undefined,
    version: Number(trRow.version ?? 1),
  };
}

export function mapRelationalActivityLogToDto(row: any): WipActivityLogDto {
  return {
    id: row.id,
    moId: row.manufacturingOrderId,
    moNumber: row.moNumber,
    partId: row.partId || row.manufacturingOrder?.partId || undefined,
    partCode: row.manufacturingOrder?.part?.partNumber || undefined,
    partName: row.manufacturingOrder?.part?.name || undefined,
    operationId: row.productionOperationId || '',
    stepNumber: Number(row.stepNumber || 0),
    stepName: row.stepName,
    activityType: (row.activityType || 'PRODUCTION_RUN') as WipActivityLogDto['activityType'],
    quantity: num(row.quantity),
    goodQty: row.goodQty == null ? undefined : num(row.goodQty),
    scrapQty: row.scrapQty == null ? undefined : num(row.scrapQty),
    reworkQty: row.reworkQty == null ? undefined : num(row.reworkQty),
    rejectedQty: row.rejectedQty == null ? undefined : num(row.rejectedQty),
    operatorName: row.operatorName,
    machineId: row.machineId || undefined,
    scrapReason: row.scrapReason || undefined,
    timestamp: toIsoSafe(row.timestamp),
    notes: row.notes || undefined,
  };
}

/**
 * Auth/RBAC is deferred: resolve any existing User record even when active=false.
 */
export async function resolvePostingUser(tx: any, requestedUserId?: string) {
  if (requestedUserId && requestedUserId.trim()) {
    const reqId = requestedUserId.trim();
    const byId = await tx.user.findFirst({
      where: { OR: [{ id: reqId }, { username: reqId }, { personnelCode: reqId }] },
    });
    if (byId) return byId;
  }
  const activeUser = await tx.user.findFirst({ where: { active: true }, orderBy: { createdAt: 'asc' } });
  if (activeUser) return activeUser;

  const preferred = await tx.user.findFirst({
    where: { OR: [{ id: 'USR-OP-01' }, { id: 'USR-ADMIN' }, { id: 'OPR-001' }, { username: 'admin' }] },
    orderBy: { createdAt: 'asc' },
  });
  if (preferred) return preferred;

  const anyUser = await tx.user.findFirst({ orderBy: { createdAt: 'asc' } });
  if (!anyUser) {
    throw new WipServiceError('هیچ رکورد کاربری در جدول users پایگاه داده یافت نشد.', 400);
  }
  return anyUser;
}

const CANONICAL_LOCATION_DEFAULTS: Array<{
  prefix: string;
  warehouseCode: string;
  warehouseName: string;
  warehouseType: 'RAW_MATERIALS' | 'WIP' | 'FINISHED_GOODS' | 'SCRAP';
  aisle: string;
}> = [
  {
    prefix: 'LOC-RAW-',
    warehouseCode: 'WH-RAW',
    warehouseName: 'انبار مرکزی رول و ورق مواد اولیه',
    warehouseType: 'RAW_MATERIALS',
    aisle: 'B',
  },
  {
    prefix: 'LOC-WELD-',
    warehouseCode: 'WH-WIP-WELD',
    warehouseName: 'انبار پای کار جوشکاری و مونتاژ',
    warehouseType: 'WIP',
    aisle: 'W',
  },
  {
    prefix: 'LOC-PAINT-',
    warehouseCode: 'WH-WIP-WELD',
    warehouseName: 'انبار پای کار جوشکاری و مونتاژ',
    warehouseType: 'WIP',
    aisle: 'W',
  },
  {
    prefix: 'LOC-ASY-',
    warehouseCode: 'WH-WIP-WELD',
    warehouseName: 'انبار پای کار جوشکاری و مونتاژ',
    warehouseType: 'WIP',
    aisle: 'W',
  },
  {
    prefix: 'LOC-WIP-',
    warehouseCode: 'WH-WIP-STAMP',
    warehouseName: 'انبار پای کار سالن پرس (WIP)',
    warehouseType: 'WIP',
    aisle: 'P',
  },
  {
    prefix: 'LOC-FIN-',
    warehouseCode: 'WH-FINISHED',
    warehouseName: 'انبار محصول نهایی',
    warehouseType: 'FINISHED_GOODS',
    aisle: 'F',
  },
  {
    prefix: 'LOC-SCRAP-',
    warehouseCode: 'WH-SCRAP',
    warehouseName: 'انبار ضایعات و قراضه',
    warehouseType: 'SCRAP',
    aisle: 'S',
  },
];

export async function resolveLocationByCodeOrId(tx: any, codeOrId: string) {
  if (!codeOrId || !codeOrId.trim()) {
    throw new WipServiceError('کد موقعیت انبار الزامی است.', 400);
  }
  const key = codeOrId.trim();
  const byId = await tx.warehouseLocation.findFirst({
    where: { id: key, active: true },
    include: { warehouse: true },
  });
  if (byId) return byId;

  const rows = await tx.warehouseLocation.findMany({
    where: { code: key, active: true },
    include: { warehouse: true },
  });
  if (rows.length === 1) {
    return rows[0];
  }
  if (rows.length > 1) {
    throw new WipServiceError(
      `موقعیت انبار با کد «${key}» باید دقیقاً به یک لوکیشن فعال متصل شود (تعداد یافت‌شده: ${rows.length}).`,
      400,
    );
  }

  // When a canonical shop-floor/WIP location (e.g. LOC-WIP-BEND, LOC-WIP-TRIM, LOC-WELD-IN)
  // has not been seeded yet in this database, reactivate or deterministically provision it
  // under its canonical warehouse inside the same transaction so MO release & shop-floor ops succeed.
  const upperKey = key.toUpperCase();
  const canonicalSpec = CANONICAL_LOCATION_DEFAULTS.find(spec => upperKey.startsWith(spec.prefix));
  if (!canonicalSpec) {
    throw new WipServiceError(
      `موقعیت انبار با کد «${key}» باید دقیقاً به یک لوکیشن فعال متصل شود (تعداد یافت‌شده: 0).`,
      400,
    );
  }

  // 1. Check if an inactive row with this exact code already exists -> reactivate safely
  const inactiveRows = await tx.warehouseLocation.findMany({
    where: { code: key },
    include: { warehouse: true },
  });
  if (inactiveRows.length === 1 && inactiveRows[0].warehouse?.active) {
    return tx.warehouseLocation.update({
      where: { id: inactiveRows[0].id },
      data: { active: true },
      include: { warehouse: true },
    });
  }

  // 2. Resolve canonical active warehouse (by code -> by type -> create canonical warehouse)
  let targetWarehouse = await tx.warehouse.findFirst({
    where: { code: canonicalSpec.warehouseCode, active: true },
  });
  if (!targetWarehouse) {
    targetWarehouse = await tx.warehouse.findFirst({
      where: { type: canonicalSpec.warehouseType, active: true },
      orderBy: { code: 'asc' },
    });
  }
  if (!targetWarehouse) {
    const existingInactiveWh = await tx.warehouse.findFirst({
      where: { code: canonicalSpec.warehouseCode },
    });
    if (existingInactiveWh) {
      targetWarehouse = await tx.warehouse.update({
        where: { id: existingInactiveWh.id },
        data: { active: true },
      });
    } else {
      targetWarehouse = await tx.warehouse.create({
        data: {
          code: canonicalSpec.warehouseCode,
          name: canonicalSpec.warehouseName,
          type: canonicalSpec.warehouseType,
          active: true,
        },
      });
    }
  }

  const suffix = upperKey.slice(canonicalSpec.prefix.length) || 'GEN';
  return tx.warehouseLocation.create({
    data: {
      warehouseId: targetWarehouse.id,
      code: key,
      aisle: canonicalSpec.aisle,
      rack: suffix.slice(0, 16),
      bin: suffix.slice(0, 8),
      active: true,
    },
    include: { warehouse: true },
  });
}

async function resolveOperationStagingLocationInTx(tx: any, op: any) {
  const processType = String(op?.operation?.processType || '').toUpperCase();
  const explicitLoc = op?.locationId
    ? await tx.warehouseLocation.findUnique({ where: { id: op.locationId }, include: { warehouse: true } })
    : null;
  const resolved =
    explicitLoc ||
    (await resolveLocationByCodeOrId(
      tx,
      op?.warehouseLocationCode || getLocationForProcess(processType, Number(op?.stepNumber || 10)),
    ));

  // Guard: an ASSEMBLY production operation's staging bin must live in WIP (WH-WIP-WELD / LOC-ASY-IN),
  // NEVER inside the Finished Goods warehouse (WH-FINISHED / LOC-FIN-P1).
  if (
    resolved &&
    processType === 'ASSEMBLY' &&
    (resolved.warehouse?.type === 'FINISHED_GOODS' || resolved.code === 'LOC-FIN-P1')
  ) {
    const wipLoc = await resolveLocationByCodeOrId(tx, 'LOC-ASY-IN');
    if (op?.id && wipLoc?.id && typeof tx.productionOperation?.update === 'function') {
      await tx.productionOperation
        .update({
          where: { id: op.id },
          data: { locationId: wipLoc.id, warehouseLocationCode: wipLoc.code },
        })
        .catch(() => {});
    }
    return wipLoc;
  }
  return resolved;
}

export async function resolveOutputDestination(tx: any, mo: any, part: any) {
  if (mo?.outputWarehouseId && mo?.outputLocationId) {
    const loc = await tx.warehouseLocation.findFirst({
      where: { id: mo.outputLocationId, warehouseId: mo.outputWarehouseId, active: true },
      include: { warehouse: true },
    });
    if (loc && loc.warehouse?.active) return loc;
  }
  if (mo?.outputWarehouseId) {
    const loc = await tx.warehouseLocation.findFirst({
      where: { warehouseId: mo.outputWarehouseId, active: true, warehouse: { active: true } },
      include: { warehouse: true },
      orderBy: { code: 'asc' },
    });
    if (loc) return loc;
  }
  if (part?.targetWarehouseId && part?.targetLocationId) {
    const loc = await tx.warehouseLocation.findFirst({
      where: { id: part.targetLocationId, warehouseId: part.targetWarehouseId, active: true },
      include: { warehouse: true },
    });
    if (loc && loc.warehouse?.active) return loc;
  }
  if (part?.targetWarehouseId) {
    const loc = await tx.warehouseLocation.findFirst({
      where: { warehouseId: part.targetWarehouseId, active: true, warehouse: { active: true } },
      include: { warehouse: true },
      orderBy: { code: 'asc' },
    });
    if (loc) return loc;
  }

  const desiredWarehouseType = part?.category === 'FINISHED_GOOD' ? 'FINISHED_GOODS' : 'WIP';
  const warehouses = await tx.warehouse.findMany({
    where: { type: desiredWarehouseType, active: true },
    include: {
      locations: {
        where: { active: true },
        orderBy: { code: 'asc' },
      },
    },
    orderBy: { code: 'asc' },
  });

  for (const wh of warehouses) {
    if (wh.locations?.length) {
      const loc = wh.locations[0];
      return { ...loc, warehouse: wh };
    }
  }

  throw new WipServiceError(
    `انبار و موقعیت مقصد نهایی برای قطعه «${part?.partNumber || ''}» (${desiredWarehouseType}) تعریف نشده است.`,
    400,
  );
}

export async function executeStepAutoReceiptInTx(
  tx: any,
  args: {
    mo: any;
    op: any;
    stepMeta: RouteStepExtendedMeta;
    goodQty: number;
    postingUserId: string;
    operatorName?: string;
    machineId?: string | null;
    productionReportId?: string | null;
    trigger: 'ON_PRODUCTION_REPORT' | 'ON_STEP_COMPLETE';
    reportDate: Date;
    alreadyCreditedWarehouseId?: string | null;
    alreadyCreditedPartId?: string | null;
    alreadyCreditedPartIds?: string[];
  },
): Promise<{ documentNumber: string; partCode: string; quantity: number; creditedStock: boolean } | null> {
  const {
    mo,
    op,
    stepMeta,
    goodQty,
    postingUserId,
    operatorName,
    machineId,
    productionReportId,
    trigger,
    reportDate,
    alreadyCreditedWarehouseId,
    alreadyCreditedPartId,
    alreadyCreditedPartIds,
  } = args;

  if (!stepMeta?.autoReceiptEnabled || !Number.isFinite(goodQty) || goodQty <= 0) {
    return null;
  }

  const ratio =
    Number.isFinite(Number(stepMeta.autoReceiptYieldRatio)) && Number(stepMeta.autoReceiptYieldRatio) > 0
      ? Number(stepMeta.autoReceiptYieldRatio)
      : 1;
  let receiptQty = round6(goodQty * ratio);
  if (receiptQty <= 0) return null;

  const isCustomPart =
    stepMeta.autoReceiptTargetType === 'CUSTOM_PART' &&
    Boolean(stepMeta.autoReceiptPartId || stepMeta.autoReceiptPartCode);

  const receiptPart = isCustomPart
    ? await tx.part.findFirst({
        where: {
          OR: [
            ...(stepMeta.autoReceiptPartId ? [{ id: stepMeta.autoReceiptPartId }] : []),
            ...(stepMeta.autoReceiptPartCode ? [{ partNumber: stepMeta.autoReceiptPartCode }] : []),
          ],
        },
        include: { unit: true },
      })
    : mo.part?.unitId
      ? mo.part
      : await tx.part.findUnique({ where: { id: mo.partId }, include: { unit: true } });

  if (!receiptPart) return null;

  // Hard guard: if this part was ALREADY credited in the same report (e.g., by 2-cavity co-product or final-op transfer),
  // NEVER create a second stock balance increment or a duplicate RECEIPT InventoryDocument.
  const creditedPartIdSet = new Set<string>(
    [alreadyCreditedPartId, ...(alreadyCreditedPartIds || [])].filter(Boolean) as string[],
  );
  if (creditedPartIdSet.has(receiptPart.id)) {
    return null;
  }

  let destLoc: any = null;
  if (stepMeta.autoReceiptCategory === 'FINISHED_GOOD' || stepMeta.autoReceiptCategory === 'WIP_PART') {
    const desiredWhType = stepMeta.autoReceiptCategory === 'FINISHED_GOOD' ? 'FINISHED_GOODS' : 'WIP';
    const warehouses = await tx.warehouse.findMany({
      where: { type: desiredWhType, active: true },
      include: {
        locations: {
          where: { active: true },
          orderBy: { code: 'asc' },
        },
      },
      orderBy: { code: 'asc' },
    });
    for (const wh of warehouses || []) {
      if (wh.locations?.length) {
        destLoc = { ...wh.locations[0], warehouse: wh };
        break;
      }
    }
  }
  if (!destLoc) {
    destLoc = await resolveOutputDestination(tx, null, receiptPart);
  }
  if (!destLoc) return null;

  const idempotencyKey = `AUTO-RCPT-${mo.id}-${op.id}-${trigger}-${productionReportId || 'STEP_DONE'}`;
  const existingByKey = await tx.inventoryDocument.findUnique({
    where: { idempotencyKey },
  });
  if (existingByKey) {
    return {
      documentNumber: existingByKey.documentNumber,
      partCode: receiptPart.partNumber,
      quantity: receiptQty,
      creditedStock: false,
    };
  }

  if (productionReportId) {
    const existingReportTx = await tx.inventoryTransaction.findFirst({
      where: {
        manufacturingOrderId: mo.id,
        productionOperationId: op.id,
        productionReportId,
        partId: receiptPart.id,
        transactionType: 'INBOUND',
        qualityStatus: 'AVAILABLE',
        postingStatus: 'POSTED',
      },
      select: { id: true },
    });
    if (existingReportTx) {
      return null;
    }
  }

  if (trigger === 'ON_STEP_COMPLETE') {
    const existingOpReceipts = await tx.inventoryDocumentLine.findMany({
      where: {
        partId: receiptPart.id,
        productionOperationId: op.id,
        document: {
          referenceNumber: mo.moNumber,
          documentType: 'RECEIPT',
          postingStatus: 'POSTED',
          isReversed: false,
        },
      },
      select: { quantity: true },
    });
    const alreadyReceiptedOnOp = round6(
      (existingOpReceipts || []).reduce((sum: number, l: any) => sum + num(l.quantity), 0),
    );
    const existingOpInbounds = await tx.inventoryTransaction.findMany({
      where: {
        manufacturingOrderId: mo.id,
        productionOperationId: op.id,
        partId: receiptPart.id,
        warehouseId: destLoc.warehouseId,
        transactionType: 'INBOUND',
        qualityStatus: 'AVAILABLE',
        postingStatus: 'POSTED',
        documentId: null,
      },
      select: { quantity: true },
    });
    const alreadyDirectInbound = round6(
      (existingOpInbounds || []).reduce((sum: number, row: any) => sum + num(row.quantity), 0),
    );
    receiptQty = Math.max(0, round6(receiptQty - Math.max(alreadyReceiptedOnOp, alreadyDirectInbound)));
    if (receiptQty <= 1e-6) {
      return null;
    }
  }

  const skipStockIncrement = Boolean(
    alreadyCreditedPartId &&
      alreadyCreditedWarehouseId &&
      receiptPart.id === alreadyCreditedPartId &&
      destLoc.warehouseId === alreadyCreditedWarehouseId,
  );
  if (skipStockIncrement) {
    return null;
  }

  const unitWeightKg =
    num(receiptPart.weightNetKg) > 0 ? num(receiptPart.weightNetKg) : num(receiptPart.weightGrossKg);
  const receiptWeightKg = round6(receiptQty * unitWeightKg);

  let balanceAfter: { quantityAfter: number; weightAfter: number } | null = null;
  if (!skipStockIncrement) {
    balanceAfter = await adjustStockBalance(tx, {
      partId: receiptPart.id,
      warehouseId: destLoc.warehouseId,
      locationId: destLoc.id,
      materialLotId: null,
      physicalCoilId: null,
      ownership: 'COMPANY_OWNED',
      contractId: null,
      contractNumber: null,
      qualityStatus: 'AVAILABLE',
      quantity: receiptQty,
      weightKg: receiptWeightKg,
      direction: 1,
      now: reportDate,
    });
  }

  const docNumber = `RCV-AUTO-${Date.now()}-${randomUUID().slice(0, 5).toUpperCase()}`;
  const customNote = stepMeta.autoReceiptNotes ? `${stepMeta.autoReceiptNotes} — ` : '';
  const triggerFa = trigger === 'ON_STEP_COMPLETE' ? 'تأیید نهایی مرحله' : 'ثبت تولید سالم مرحله';

  const doc = await tx.inventoryDocument.create({
    data: {
      documentNumber: docNumber,
      documentType: 'RECEIPT',
      documentDate: reportDate,
      documentStatus: 'CONFIRMED',
      postingStatus: 'POSTED',
      warehouseId: destLoc.warehouseId,
      referenceType: 'MANUFACTURING_ORDER',
      referenceNumber: mo.moNumber,
      idempotencyKey,
      createdByUserId: postingUserId,
      postedByUserId: postingUserId,
      postedAt: reportDate,
      notes: `${customNote}رسید خودکار انبار (GOODS_RECEIPT) هنگام ${triggerFa} ${op.stepNumber} (${op.stepCode || ''}) دستور ساخت ${mo.moNumber}`,
    },
  });

  const docLine = await tx.inventoryDocumentLine.create({
    data: {
      documentId: doc.id,
      lineNumber: 1,
      partId: receiptPart.id,
      productionOperationId: op.id,
      locationId: destLoc.id,
      targetLocationId: destLoc.id,
      quantity: receiptQty,
      unitId: receiptPart.unitId,
      weightKg: receiptWeightKg,
      ownership: 'COMPANY_OWNED',
      qualityStatus: 'AVAILABLE',
      notes: `قانون رسید خودکار مرحله ${op.stepNumber} (ضریب ${ratio}) دستور ${mo.moNumber}`,
    },
  });

  if (!skipStockIncrement && balanceAfter) {
    await tx.inventoryTransaction.create({
      data: {
        transactionNumber: `${docNumber}-IN`,
        documentId: doc.id,
        documentLineId: docLine.id,
        productionOperationId: op.id,
        transactionType: 'INBOUND',
        partId: receiptPart.id,
        warehouseId: destLoc.warehouseId,
        locationId: destLoc.id,
        quantity: receiptQty,
        quantitySigned: receiptQty,
        unitId: receiptPart.unitId,
        weightKg: receiptWeightKg,
        weightKgSigned: receiptWeightKg,
        ownership: 'COMPANY_OWNED',
        qualityStatus: 'AVAILABLE',
        balanceAfter: balanceAfter.quantityAfter,
        balanceKgAfter: balanceAfter.weightAfter,
        postingStatus: 'POSTED',
        createdByUserId: postingUserId,
        productionReportId: productionReportId || null,
        manufacturingOrderId: mo.id,
        transactionDate: reportDate,
      },
    });
  }

  await tx.productionActivityLog.create({
    data: {
      manufacturingOrderId: mo.id,
      moNumber: mo.moNumber,
      partId: receiptPart.id,
      productionOperationId: op.id,
      stepNumber: op.stepNumber,
      stepName: op.stepName || op.operation?.name || `مرحله ${op.stepNumber}`,
      activityType: 'AUTO_TRANSFER',
      quantity: receiptQty,
      operatorName: operatorName || 'اپراتور تولید',
      machineId: machineId || null,
      productionReportId: productionReportId || null,
      timestamp: reportDate,
      notes: `اجرای قانون رسید خودکار (GOODS_RECEIPT): ${receiptQty} عدد از «${receiptPart.name}» (${receiptPart.partNumber}) در انبار (${destLoc.code}) — سند ${docNumber}`,
    },
  });

  return {
    documentNumber: docNumber,
    partCode: receiptPart.partNumber,
    quantity: receiptQty,
    creditedStock: !skipStockIncrement,
  };
}

const MO_INCLUDE = {
  part: { include: { unit: true } },
  route: { select: { id: true, version: true } },
  plan: { select: { id: true, planNumber: true, title: true, startDate: true, endDate: true, status: true } },
  planLine: { select: { id: true, plannedQty: true, producedQty: true, plannedStartDate: true, plannedEndDate: true } },
  parentMo: { select: { id: true, moNumber: true } },
  outputWarehouse: true,
  outputLocation: true,
  coilIssueReturnRecords: {
    include: {
      coil: { include: { part: true } },
      part: true,
    },
    orderBy: { issuedAt: 'asc' as const },
  },
  operations: {
    include: {
      operation: true,
      plannedMachine: true,
      plannedDie: true,
      warehouse: true,
      location: true,
      inputPart: { include: { unit: true } },
      outputPart: { include: { unit: true } },
      assignments: {
        include: { machine: true, shift: true },
        orderBy: [{ assignedDate: 'asc' as const }, { createdAt: 'asc' as const }],
      },
    },
    orderBy: [{ sequence: 'asc' as const }, { stepNumber: 'asc' as const }],
  },
};

function computeMoReconciliationFromRow(moRow: any, pendingTransfers: any[]): MoReconciliationReport {
  const opsSorted = [...(moRow.operations || [])].sort(
    (a: any, b: any) => (a.sequence ?? a.stepNumber) - (b.sequence ?? b.stepNumber) || a.stepNumber - b.stepNumber,
  );

  let totalWaiting = 0;
  let totalInProgress = 0;
  let totalReady = 0;
  let totalScrap = 0;
  let totalRework = 0;
  let totalRejected = 0;

  const operationsBreakdown = opsSorted.map((op: any) => {
    const w = num(op.waitingInputQty);
    const p = num(op.inProgressQty);
    const r = num(op.readyForTransferQty);
    const s = num(op.outputScrapQty);
    const rw = num(op.outputReworkQty);
    const rj = num(op.outputRejectedQty);
    const trOut = num(op.transferredQty);

    totalWaiting += w;
    totalInProgress += p;
    totalReady += r;
    totalScrap += s;
    totalRework += rw;
    totalRejected += rj;

    return {
      stepNumber: op.stepNumber,
      stepCode: op.stepCode || op.operation?.code || `OP${op.stepNumber}`,
      stepName: op.stepName || op.operation?.name || '',
      waitingInput: w,
      inProgress: p,
      readyForTransfer: r,
      transferredOut: trOut,
      scrap: s,
      rework: rw,
      rejected: rj,
    };
  });

  const totalInTransit = pendingTransfers
    .filter(t => t.manufacturingOrderId === moRow.id && t.status === 'DISPATCHED')
    .reduce((sum, t) => sum + num(t.quantity), 0);

  const initialInput = num(moRow.initialInputQty);
  const totalCurrentWip = round6(totalWaiting + totalInProgress + totalReady);
  const totalCompleted = num(moRow.completedQty);
  const accountedTotal = round6(
    totalCurrentWip + totalInTransit + totalCompleted + totalScrap + totalRework + totalRejected,
  );
  const discrepancy = round6(accountedTotal - initialInput);

  return {
    moId: moRow.id,
    moNumber: moRow.moNumber,
    partCode: moRow.part?.partNumber || '',
    partName: moRow.part?.name || '',
    initialInputQuantity: initialInput,
    totalCurrentWip,
    totalInTransit,
    totalCompleted,
    totalScrap,
    totalRework,
    totalRejected,
    accountedTotal,
    discrepancy,
    isConserved: Math.abs(discrepancy) < 1e-6,
    operationsBreakdown,
    auditTimestamp: new Date().toISOString(),
  };
}

async function fetchAllManufacturingOrderRows(prisma: any): Promise<any[]> {
  return getOrComputeCached(
    'wip:all-manufacturing-orders',
    45_000,
    () =>
      prisma.manufacturingOrder.findMany({
        include: MO_INCLUDE,
        orderBy: [{ createdAt: 'desc' }],
      }),
    Boolean(testPrismaOverride),
  );
}

async function fetchActiveBomByPartIdMap(prisma: any): Promise<Map<string, string>> {
  const map = new Map<string, string>();
  try {
    if (typeof prisma?.bom?.findMany === 'function') {
      const boms = await prisma.bom.findMany({
        where: { isActive: true, items: { some: {} } },
        select: { id: true, assemblyPartId: true },
      });
      for (const b of boms) {
        if (b.assemblyPartId && !map.has(b.assemblyPartId)) {
          map.set(b.assemblyPartId, b.id);
        }
      }
    }
  } catch {
    // non-fatal if bom table not initialized
  }
  return map;
}

export async function listManufacturingOrdersDb(): Promise<Array<WipManufacturingOrderDto & { version: number }>> {
  const prisma = getWipPrisma();
  const [rows, activeBomByPartId] = await Promise.all([
    fetchAllManufacturingOrderRows(prisma),
    fetchActiveBomByPartIdMap(prisma),
  ]);
  return rows.map(row => mapRelationalMoToWipDto(row, activeBomByPartId));
}

async function fetchIssuedMaterialsForMo(prisma: any, moNumber: string, operationIds: string[] = []) {
  if (!moNumber && operationIds.length === 0) return [];
  try {
    const orFilters: any[] = [];
    if (moNumber) {
      orFilters.push({
        document: {
          documentType: 'ISSUE',
          postingStatus: 'POSTED',
          referenceType: 'MANUFACTURING_ORDER',
          referenceNumber: moNumber,
        },
      });
      orFilters.push({
        document: {
          documentType: 'ISSUE',
          postingStatus: 'POSTED',
          referenceNumber: { contains: moNumber },
        },
      });
    }
    if (operationIds.length > 0) {
      orFilters.push({
        productionOperationId: { in: operationIds },
        document: {
          documentType: 'ISSUE',
          postingStatus: 'POSTED',
        },
      });
    }
    const lines = await prisma.inventoryDocumentLine.findMany({
      where: orFilters.length === 1 ? orFilters[0] : { OR: orFilters },
      include: {
        document: { select: { id: true, documentNumber: true, postedAt: true, createdAt: true } },
        part: { select: { id: true, partNumber: true, name: true, unit: { select: { code: true, symbol: true } } } },
        unit: { select: { code: true, symbol: true } },
      },
      orderBy: [{ document: { postedAt: 'desc' } }, { lineNumber: 'asc' }],
    });
    return lines.map((line: any) => ({
      id: line.id,
      documentId: line.documentId,
      documentNumber: line.document?.documentNumber || '',
      postedAt: line.document?.postedAt ? new Date(line.document.postedAt).toISOString() : null,
      partId: line.partId,
      partCode: line.part?.partNumber || '',
      partName: line.part?.name || '',
      unitCode: line.unit?.code || line.part?.unit?.code || 'PCS',
      quantity: num(line.quantity),
      weightKg: num(line.weightKg),
      productionOperationId: line.productionOperationId || null,
      notes: line.notes || '',
    }));
  } catch (err) {
    console.error('[fetchIssuedMaterialsForMo] failed:', err);
    return [];
  }
}

export async function getManufacturingOrderByIdDb(idOrNumber: string) {
  const prisma = getWipPrisma();
  const row = await prisma.manufacturingOrder.findFirst({
    where: { OR: [{ id: idOrNumber }, { moNumber: idOrNumber }] },
    include: MO_INCLUDE,
  });
  if (row) {
    const opIds = (row.operations || []).map((o: any) => o.id);
    const issuedMaterials = await fetchIssuedMaterialsForMo(prisma, row.moNumber, opIds);
    return { ...mapRelationalMoToWipDto(row), issuedMaterials };
  }

  const link = await prisma.wipManufacturingOrderLink.findUnique({
    where: { wipManufacturingOrderId: idOrNumber },
    select: { manufacturingOrderId: true },
  });
  if (!link) return null;
  const linkedRow = await prisma.manufacturingOrder.findUnique({
    where: { id: link.manufacturingOrderId },
    include: MO_INCLUDE,
  });
  if (!linkedRow) return null;
  const linkedOpIds = (linkedRow.operations || []).map((o: any) => o.id);
  const issuedMaterials = await fetchIssuedMaterialsForMo(prisma, linkedRow.moNumber, linkedOpIds);
  return { ...mapRelationalMoToWipDto(linkedRow), issuedMaterials };
}

export async function listWipTransfersDb() {
  const prisma = getWipPrisma();
  const [rows, mos, parts] = await Promise.all([
    prisma.productionTransfer.findMany({
      include: {
        fromWarehouse: { select: { id: true, code: true, name: true } },
        toWarehouse: { select: { id: true, code: true, name: true } },
        fromLocation: { select: { id: true, code: true } },
        toLocation: { select: { id: true, code: true } },
      },
      orderBy: [{ dispatchedAt: 'desc' }],
      take: 500,
    }),
    prisma.manufacturingOrder.findMany({
      select: { id: true, moNumber: true },
    }),
    prisma.part.findMany({
      select: { id: true, partNumber: true, name: true },
    }),
  ]);
  const moById = new Map(mos.map((m: any) => [m.id, m]));
  const partById = new Map(parts.map((p: any) => [p.id, p]));
  return rows.map((row: any) =>
    mapRelationalTransferToDto({
      ...row,
      manufacturingOrder: row.manufacturingOrderId ? moById.get(row.manufacturingOrderId) || null : null,
      part: row.partId ? partById.get(row.partId) || null : null,
    }),
  );
}

export async function listProductionActivityLogsDb() {
  const prisma = getWipPrisma();
  const [rows, mos, parts] = await Promise.all([
    prisma.productionActivityLog.findMany({
      orderBy: [{ timestamp: 'desc' }],
      take: 500,
    }),
    prisma.manufacturingOrder.findMany({
      select: { id: true, partId: true },
    }),
    prisma.part.findMany({
      select: { id: true, partNumber: true, name: true },
    }),
  ]);
  const partById = new Map(parts.map((p: any) => [p.id, p]));
  const moById = new Map(
    mos.map((m: any) => [
      m.id,
      {
        partId: m.partId,
        part: m.partId ? partById.get(m.partId) || null : null,
      },
    ]),
  );
  return rows.map((row: any) => {
    const moInfo = row.manufacturingOrderId ? moById.get(row.manufacturingOrderId) || null : null;
    const directPart = row.partId ? partById.get(row.partId) || null : null;
    return mapRelationalActivityLogToDto({
      ...row,
      manufacturingOrder: moInfo || (directPart ? { partId: row.partId, part: directPart } : null),
    });
  });
}

export async function calculateMoReconciliationDb(moIdOrNumber: string): Promise<MoReconciliationReport | null> {
  const prisma = getWipPrisma();
  let moRow = await prisma.manufacturingOrder.findFirst({
    where: { OR: [{ id: moIdOrNumber }, { moNumber: moIdOrNumber }] },
    include: MO_INCLUDE,
  });
  if (!moRow) {
    const link = await prisma.wipManufacturingOrderLink.findUnique({
      where: { wipManufacturingOrderId: moIdOrNumber },
      select: { manufacturingOrderId: true },
    });
    if (link) {
      moRow = await prisma.manufacturingOrder.findUnique({
        where: { id: link.manufacturingOrderId },
        include: MO_INCLUDE,
      });
    }
  }
  if (!moRow) return null;

  const pendingTransfers = await prisma.productionTransfer.findMany({
    where: { manufacturingOrderId: moRow.id, status: 'DISPATCHED' },
  });
  return computeMoReconciliationFromRow(moRow, pendingTransfers);
}

export async function getWipDashboardMetricsDb(): Promise<WipDashboardMetrics> {
  const prisma = getWipPrisma();
  const [moRows, pendingTransfers, activeBomByPartId] = await Promise.all([
    fetchAllManufacturingOrderRows(prisma),
    prisma.productionTransfer.findMany({ where: { status: 'DISPATCHED' } }),
    fetchActiveBomByPartIdMap(prisma),
  ]);

  let totalWaitingQty = 0;
  let totalInProgressQty = 0;
  let totalReadyForTransferQty = 0;
  let totalCompletedQty = 0;
  let totalScrapQty = 0;
  let totalReworkQty = 0;
  let totalRejectedQty = 0;
  let ignoredInvalidMoCount = 0;

  const opStatsMap = new Map<string, {
    operationName: string;
    stepCode: string;
    waitingQty: number;
    inProgressQty: number;
    readyQty: number;
    totalAgingHours: number;
    count: number;
  }>();

  const nowMs = Date.now();
  let allConserved = true;
  const validDtos: Array<WipManufacturingOrderDto & { version: number }> = [];

  for (const mo of moRows) {
    const dto = mapRelationalMoToWipDto(mo, activeBomByPartId);
    // Ignore records without an associated BOM or without a valid production cycle in active WIP KPIs
    if (!dto.hasBom || !dto.hasValidCycle || dto.status === 'CANCELLED') {
      ignoredInvalidMoCount += 1;
      continue;
    }
    validDtos.push(dto);

    totalCompletedQty += num(mo.completedQty);
    totalScrapQty += num(mo.scrapQty);
    totalReworkQty += num(mo.totalReworkQty);
    totalRejectedQty += num(mo.totalRejectedQty);

    const rec = computeMoReconciliationFromRow(mo, pendingTransfers);
    if (!rec.isConserved) allConserved = false;

    for (const op of mo.operations || []) {
      const wait = num(op.waitingInputQty);
      const prog = num(op.inProgressQty);
      const ready = num(op.readyForTransferQty);
      totalWaitingQty += wait;
      totalInProgressQty += prog;
      totalReadyForTransferQty += ready;

      const stepCode = op.stepCode || op.operation?.code || `OP${op.stepNumber}`;
      const stepName = op.stepName || op.operation?.name || '';
      const key = `${stepCode}_${stepName}`;
      const stat = opStatsMap.get(key) || {
        operationName: stepName,
        stepCode,
        waitingQty: 0,
        inProgressQty: 0,
        readyQty: 0,
        totalAgingHours: 0,
        count: 0,
      };
      stat.waitingQty += wait;
      stat.inProgressQty += prog;
      stat.readyQty += ready;
      const actTime = new Date(op.lastActivityAt || op.updatedAt || op.createdAt).getTime();
      stat.totalAgingHours += Math.max(0, (nowMs - actTime) / 3600000);
      stat.count += 1;
      opStatsMap.set(key, stat);
    }
  }

  const validMoIds = new Set(validDtos.map(m => m.id));
  const validPendingTransfers = pendingTransfers.filter((t: any) => validMoIds.has(t.manufacturingOrderId));
  const totalInTransitQty = validPendingTransfers.reduce((sum: number, t: any) => sum + num(t.quantity), 0);
  const bottleneckOperations = Array.from(opStatsMap.values())
    .map(stat => ({
      operationName: stat.operationName,
      stepCode: stat.stepCode,
      waitingQty: stat.waitingQty,
      inProgressQty: stat.inProgressQty,
      readyQty: stat.readyQty,
      agingHoursAvg: stat.count > 0 ? Math.round((stat.totalAgingHours / stat.count) * 10) / 10 : 0,
    }))
    .sort((a, b) => (b.waitingQty + b.inProgressQty) - (a.waitingQty + a.inProgressQty));

  return {
    totalMoCount: validDtos.length,
    activeMoCount: validDtos.filter(m => m.status === 'IN_PROGRESS' || m.status === 'RELEASED').length,
    totalWaitingQty,
    totalInProgressQty,
    totalReadyForTransferQty,
    totalInTransitQty,
    totalCompletedQty,
    totalScrapQty,
    totalReworkQty,
    totalRejectedQty,
    overallConservationIntegrity: allConserved,
    bottleneckOperations,
    pendingTransfersCount: validPendingTransfers.length,
    ignoredInvalidMoCount,
  };
}

export async function listAvailableMaterialSourcesDb() {
  const prisma = getWipPrisma();
  const rows = await prisma.stockBalance.findMany({
    where: {
      qualityStatus: 'AVAILABLE',
      quantityAvailable: { gt: 0 },
      warehouse: { active: true, type: { not: 'SCRAP' } },
      part: { active: true },
      NOT: {
        AND: [{ warehouse: { type: 'WIP' } }, { part: { category: 'RAW_MATERIAL' } }],
      },
    },
    include: {
      part: { include: { unit: true } },
      warehouse: { select: { id: true, code: true, name: true, type: true } },
      location: { select: { id: true, code: true } },
      materialLot: { select: { id: true, lotNumber: true } },
      physicalCoil: { select: { id: true, coilId: true, coilPackNumber: true } },
    },
    orderBy: [{ part: { partNumber: 'asc' } }, { updatedAt: 'desc' }],
  });

  return rows.map((row: any) => ({
    id: row.id,
    partId: row.partId,
    partCode: row.part.partNumber,
    partName: row.part.name,
    partCategory: row.part.category,
    unitCode: row.part.unit.code,
    unitSymbol: row.part.unit.symbol,
    warehouseId: row.warehouseId,
    warehouseCode: row.warehouse.code,
    warehouseName: row.warehouse.name,
    warehouseType: row.warehouse.type,
    locationId: row.locationId,
    locationCode: row.location?.code || '',
    physicalCoilId: row.physicalCoilId,
    coilId: row.physicalCoil?.coilId || null,
    coilPackNumber: row.physicalCoil?.coilPackNumber || null,
    materialLotId: row.materialLotId,
    lotNumber: row.materialLot?.lotNumber || null,
    ownership: row.ownership,
    contractId: row.contractId,
    contractNumber: row.contractNumber,
    quantityAvailable: num(row.quantityAvailable),
    weightKgAvailable: num(row.weightKgAvailable),
  }));
}

export async function getDatabaseWipReportRowsDb(filters: { partId?: string; processType?: string; machineId?: string }) {
  const prisma = getWipPrisma();
  const orders = await prisma.manufacturingOrder.findMany({
    where: {
      status: { in: ['PLANNED', 'RELEASED', 'IN_PROGRESS', 'SUSPENDED'] },
      ...(filters.partId ? { OR: [{ partId: filters.partId }, { part: { is: { partNumber: filters.partId } } }] } : {}),
    },
    include: {
      part: { select: { id: true, partNumber: true, name: true } },
      operations: {
        where: {
          ...(filters.processType ? { operation: { is: { processType: filters.processType as any } } } : {}),
          ...(filters.machineId ? { plannedMachineId: filters.machineId } : {}),
        },
        include: {
          operation: { select: { code: true, name: true, processType: true } },
          plannedMachine: { select: { id: true, code: true, name: true, hallLocation: true } },
          location: { select: { id: true, code: true } },
          warehouse: { select: { id: true, code: true, name: true } },
          reports: { orderBy: { reportDate: 'desc' }, take: 1, select: { reportDate: true } },
        },
        orderBy: [{ sequence: 'asc' }, { stepNumber: 'asc' }],
      },
    },
    orderBy: [{ scheduledEndDate: 'asc' }, { priority: 'desc' }],
  });

  const rows: any[] = [];
  for (const order of orders) {
    for (const operation of order.operations) {
      const waitingInputQty = num(operation.waitingInputQty);
      const inProgressQty = num(operation.inProgressQty);
      const readyForTransferQty = num(operation.readyForTransferQty);
      const transferredQty = num(operation.transferredQty);
      const totalActiveWipQty = waitingInputQty + inProgressQty + readyForTransferQty;

      const lastActivityAt = (
        operation.lastActivityAt ||
        operation.reports[0]?.reportDate ||
        operation.startDate ||
        order.updatedAt
      ).toISOString();

      const warehouseLocation =
        operation.warehouseLocationCode ||
        operation.location?.code ||
        getLocationForProcess(operation.operation.processType, operation.stepNumber);

      if (totalActiveWipQty > 0 || transferredQty > 0) {
        rows.push({
          partId: order.part.id,
          partCode: order.part.partNumber,
          partName: order.part.name,
          moId: order.id,
          moNumber: order.moNumber,
          stepNumber: operation.stepNumber,
          stepCode: operation.stepCode || operation.operation.code,
          stepName: operation.stepName || operation.operation.name,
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
          dataBasis: 'POSTGRESQL_PRODUCTION_OPERATIONS_RELATIONAL',
        });
      }
    }
  }
  return rows;
}

export async function getWipPostingContextDb(moIdOrNumber: string) {
  const prisma = getWipPrisma();
  let targetOrder = await prisma.manufacturingOrder.findFirst({
    where: { OR: [{ id: moIdOrNumber }, { moNumber: moIdOrNumber }] },
    include: {
      part: { select: { id: true, partNumber: true, name: true } },
      operations: {
        include: {
          operation: { select: { processType: true, name: true } },
          plannedMachine: { select: { id: true, code: true, name: true } },
        },
        orderBy: [{ sequence: 'asc' }, { stepNumber: 'asc' }],
      },
    },
  });

  if (!targetOrder && moIdOrNumber) {
    const link = await prisma.wipManufacturingOrderLink.findUnique({
      where: { wipManufacturingOrderId: moIdOrNumber },
      select: { manufacturingOrderId: true },
    });
    if (link) {
      targetOrder = await prisma.manufacturingOrder.findUnique({
        where: { id: link.manufacturingOrderId },
        include: {
          part: { select: { id: true, partNumber: true, name: true } },
          operations: {
            include: {
              operation: { select: { processType: true, name: true } },
              plannedMachine: { select: { id: true, code: true, name: true } },
            },
            orderBy: [{ sequence: 'asc' }, { stepNumber: 'asc' }],
          },
        },
      });
    }
  }

  if (!targetOrder) return null;

  const [dbManufacturingOrders, dbShifts, dbUsers, dbMachines] = await Promise.all([
    prisma.manufacturingOrder.findMany({
      where: { partId: targetOrder.partId },
      include: {
        part: { select: { partNumber: true, name: true } },
        operations: {
          include: {
            operation: { select: { processType: true, name: true } },
            plannedMachine: { select: { id: true, code: true, name: true } },
          },
          orderBy: [{ sequence: 'asc' }, { stepNumber: 'asc' }],
        },
      },
      orderBy: { createdAt: 'desc' },
      take: 100,
    }),
    prisma.shift.findMany({
      where: { active: true },
      select: { id: true, code: true, name: true, startTime: true, endTime: true },
      orderBy: { startTime: 'asc' },
    }),
    // Auth deferred: return all configured users even if active=false
    prisma.user.findMany({
      select: { id: true, username: true, fullName: true, personnelCode: true, active: true },
      orderBy: [{ active: 'desc' }, { fullName: 'asc' }],
    }),
    prisma.machine.findMany({
      where: { active: true, status: 'ACTIVE' },
      select: { id: true, code: true, name: true },
      orderBy: { code: 'asc' },
    }),
  ]);

  return {
    manufacturingOrders: dbManufacturingOrders,
    shifts: dbShifts,
    users: dbUsers,
    machines: dbMachines,
    identityLink: { manufacturingOrderId: targetOrder.id },
  };
}

/**
 * Syncs in-memory read mirrors strictly from PostgreSQL relational tables (never wip_state_snapshots or JSON).
 * Supports secondary synchronous read consumers (managementReportsEngine, oeeAndConsumablesEngine, mrpEngine).
 */
export async function syncWipReadCacheFromPostgres(): Promise<void> {
  if (testPrismaOverride || !isDatabaseUrlConfigured()) return;
  try {
    const [mos, transfers, logs] = await Promise.all([
      listManufacturingOrdersDb(),
      listWipTransfersDb(),
      listProductionActivityLogsDb(),
    ]);
    manufacturingOrdersStore.splice(0, manufacturingOrdersStore.length, ...mos);
    wipTransfersStore.splice(0, wipTransfersStore.length, ...transfers);
    productionLogsStore.splice(0, productionLogsStore.length, ...logs);
  } catch (err) {
    console.warn('[KPIMS WIP Cache Sync] Could not refresh WIP read mirrors from PostgreSQL:', err);
  }
}

/**
 * Resolves StockBalance rows at a given location strictly scoped to the quantities owned by `moId`
 * (and optionally a specific transfer's `documentId` for IN_TRANSIT stock) according to POSTED
 * InventoryTransaction ledger entries. Prevents cross-MO or cross-transfer stock/coil/lot theft.
 */
async function resolveMoScopedBalancesInTx(
  tx: any,
  args: {
    moId: string;
    partId: string;
    warehouseId: string;
    locationId: string | null;
    qualityStatus: string;
    documentId?: string | null;
  },
): Promise<Array<{ balance: any; allowedQty: number }>> {
  const rawBalances = await tx.stockBalance.findMany({
    where: {
      partId: args.partId,
      warehouseId: args.warehouseId,
      locationId: args.locationId,
      qualityStatus: args.qualityStatus,
      ...(args.qualityStatus === 'AVAILABLE'
        ? { quantityAvailable: { gt: 0 } }
        : { quantityOnHand: { gt: 0 } }),
    },
    orderBy: [{ contractNumber: 'asc' }, { id: 'asc' }],
  });

  if (rawBalances.length === 0) return [];

  const moLedgerRows = await tx.inventoryTransaction.findMany({
    where: {
      manufacturingOrderId: args.moId,
      partId: args.partId,
      warehouseId: args.warehouseId,
      locationId: args.locationId,
      qualityStatus: args.qualityStatus,
      postingStatus: 'POSTED',
      ...(args.documentId ? { documentId: args.documentId } : {}),
    },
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
    },
  });

  const moOwnedByKey = new Map<string, number>();
  for (const row of moLedgerRows) {
    const key = buildStockKey(row);
    moOwnedByKey.set(key, round6((moOwnedByKey.get(key) || 0) + num(row.quantitySigned)));
  }

  const scoped: Array<{ balance: any; allowedQty: number }> = [];
  for (const sb of rawBalances) {
    const key = buildStockKey(sb);
    const moOwned = round6(moOwnedByKey.get(key) || 0);
    if (moOwned <= 1e-9) continue;
    const sbAvail = args.qualityStatus === 'AVAILABLE' ? num(sb.quantityAvailable) : num(sb.quantityOnHand);
    const allowedQty = round6(Math.min(sbAvail, moOwned));
    if (allowedQty > 1e-9) {
      scoped.push({ balance: sb, allowedQty });
    }
  }
  return scoped;
}

async function decrementInTransitBalance(
  tx: any,
  args: { sb: any; take: number; takeWeight: number; now: Date },
): Promise<{ quantityAfter: number; weightAfter: number }> {
  const { sb, take, takeWeight, now } = args;
  const curQty = num(sb.quantityOnHand);
  const curWeight = num(sb.weightKgOnHand);
  if (curQty + 1e-6 < take || curWeight + 1e-5 < takeWeight) {
    throw new WipServiceError('موجودی در راه (IN_TRANSIT) برای تکمیل حواله کافی نیست یا هم‌زمان تغییر کرده است.', 409, true);
  }
  const rawNextQty = round6(curQty - take);
  const rawNextWeight = round6(curWeight - takeWeight);
  if (rawNextQty < -1e-6 || rawNextWeight < -1e-5) {
    throw new WipServiceError('کسر از موجودی در راه (IN_TRANSIT) منجر به مانده منفی می‌شود؛ عملیات لغو شد.', 409, true);
  }
  const safeNextQty = rawNextQty < 0 ? 0 : rawNextQty;
  const safeNextWeight = rawNextWeight < 0 ? 0 : rawNextWeight;

  const updated = await tx.stockBalance.updateMany({
    where: {
      id: sb.id,
      qualityStatus: 'IN_TRANSIT',
      quantityOnHand: { gte: Math.max(0, take - 1e-6) },
      weightKgOnHand: { gte: Math.max(0, takeWeight - 1e-5) },
    },
    data: {
      quantityOnHand: safeNextQty,
      weightKgOnHand: safeNextWeight,
      lastTransactionAt: now,
    },
  });
  if (updated.count !== 1) {
    throw new WipServiceError('موجودی در راه (IN_TRANSIT) هم‌زمان تغییر کرده است؛ لطفاً صفحه را تازه‌سازی کنید.', 409, true);
  }
  return { quantityAfter: safeNextQty, weightAfter: safeNextWeight };
}

export async function adjustStockBalance(
  tx: any,
  args: {
    partId: string;
    warehouseId: string;
    locationId: string | null;
    materialLotId?: string | null;
    physicalCoilId?: string | null;
    ownership: string;
    contractId?: string | null;
    contractNumber?: string | null;
    qualityStatus: string;
    quantity: number;
    weightKg: number;
    direction: 1 | -1;
    now: Date;
  },
) {
  const {
    partId,
    warehouseId,
    locationId,
    materialLotId = null,
    physicalCoilId = null,
    ownership,
    contractId = null,
    contractNumber = null,
    qualityStatus,
    quantity,
    weightKg,
    direction,
    now,
  } = args;

  const existing = await tx.stockBalance.findFirst({
    where: {
      partId,
      warehouseId,
      locationId,
      materialLotId,
      physicalCoilId,
      ownership,
      contractId,
      qualityStatus,
    },
  });

  if (direction < 0) {
    if (
      !existing ||
      num(existing.quantityOnHand) + 1e-6 < quantity ||
      (qualityStatus === 'AVAILABLE' && num(existing.quantityAvailable) + 1e-6 < quantity) ||
      num(existing.weightKgOnHand) + 1e-5 < weightKg ||
      (qualityStatus === 'AVAILABLE' && num(existing.weightKgAvailable) + 1e-5 < weightKg)
    ) {
      throw new WipServiceError('موجودی آزاد در موقعیت مبدأ کافی نیست یا هم‌زمان تغییر کرده است.', 409, true);
    }
    const rawOnHand = round6(num(existing.quantityOnHand) - quantity);
    const rawAvail =
      qualityStatus === 'AVAILABLE'
        ? round6(num(existing.quantityAvailable) - quantity)
        : num(existing.quantityAvailable);
    const rawWeightOnHand = round6(num(existing.weightKgOnHand) - weightKg);
    const rawWeightAvail =
      qualityStatus === 'AVAILABLE'
        ? round6(num(existing.weightKgAvailable) - weightKg)
        : num(existing.weightKgAvailable);

    if (rawOnHand < -1e-6 || rawAvail < -1e-6 || rawWeightOnHand < -1e-5 || rawWeightAvail < -1e-5) {
      throw new WipServiceError('کسر موجودی منجر به مانده منفی در کاردکس می‌شود؛ عملیات لغو شد.', 409, true);
    }

    const nextOnHand = rawOnHand < 0 ? 0 : rawOnHand;
    const nextAvail = rawAvail < 0 ? 0 : rawAvail;
    const nextWeightOnHand = rawWeightOnHand < 0 ? 0 : rawWeightOnHand;
    const nextWeightAvail = rawWeightAvail < 0 ? 0 : rawWeightAvail;

    const updated = await tx.stockBalance.updateMany({
      where: {
        id: existing.id,
        ...(existing.version != null ? { version: existing.version } : {}),
        quantityOnHand: { gte: Math.max(0, quantity - 1e-6) },
        weightKgOnHand: { gte: Math.max(0, weightKg - 1e-5) },
        ...(qualityStatus === 'AVAILABLE'
          ? {
              quantityAvailable: { gte: Math.max(0, quantity - 1e-6) },
              weightKgAvailable: { gte: Math.max(0, weightKg - 1e-5) },
            }
          : {}),
      },
      data: {
        quantityOnHand: nextOnHand,
        quantityAvailable: nextAvail,
        weightKgOnHand: nextWeightOnHand,
        weightKgAvailable: nextWeightAvail,
        version: { increment: 1 },
        lastTransactionAt: now,
      },
    });
    if (updated.count !== 1) {
      throw new WipServiceError('موجودی مبدأ هم‌زمان تغییر کرده است؛ لطفاً صفحه را تازه‌سازی کنید.', 409, true);
    }
    return { quantityAfter: nextOnHand, weightAfter: nextWeightOnHand };
  }

  if (existing) {
    const nextOnHand = round6(num(existing.quantityOnHand) + quantity);
    const nextAvail =
      qualityStatus === 'AVAILABLE'
        ? round6(num(existing.quantityAvailable) + quantity)
        : num(existing.quantityAvailable);
    const nextWeightOnHand = round6(num(existing.weightKgOnHand) + weightKg);
    const nextWeightAvail =
      qualityStatus === 'AVAILABLE'
        ? round6(num(existing.weightKgAvailable) + weightKg)
        : num(existing.weightKgAvailable);

    const incRes = await tx.stockBalance.updateMany({
      where: {
        id: existing.id,
        ...(existing.version != null ? { version: existing.version } : {}),
      },
      data: {
        quantityOnHand: nextOnHand,
        quantityAvailable: nextAvail,
        weightKgOnHand: nextWeightOnHand,
        weightKgAvailable: nextWeightAvail,
        version: { increment: 1 },
        lastTransactionAt: now,
      },
    });
    if (incRes.count !== 1) {
      throw new WipServiceError('موجودی مقصد هم‌زمان تغییر کرده است؛ لطفاً صفحه را تازه‌سازی کنید.', 409, true);
    }
    return { quantityAfter: nextOnHand, weightAfter: nextWeightOnHand };
  }

  await tx.stockBalance.create({
    data: {
      partId,
      warehouseId,
      locationId,
      materialLotId,
      physicalCoilId,
      ownership,
      contractId,
      contractNumber,
      qualityStatus,
      quantityOnHand: quantity,
      quantityReserved: 0,
      quantityAvailable: qualityStatus === 'AVAILABLE' ? quantity : 0,
      weightKgOnHand: weightKg,
      weightKgReserved: 0,
      weightKgAvailable: qualityStatus === 'AVAILABLE' ? weightKg : 0,
      version: 1,
      lastTransactionAt: now,
    },
  });
  return { quantityAfter: quantity, weightAfter: weightKg };
}

/**
 * Helper to execute an initial or subsequent backed material load inside an active Serializable tx.
 */
async function performBackedMaterialLoadInTx(
  tx: any,
  args: {
    mo: any;
    targetOp: any;
    part: any;
    quantity: number;
    sourceStockBalanceId: string;
    sourceWeightKg?: number;
    sourceDeductQty?: number;
    issueMode?: 'PRIMARY_INPUT' | 'BOM_COMPONENT_ISSUE';
    bomComponentId?: string;
    operatorName: string;
    requestedUserId?: string;
    notes?: string;
    idempotencyKey?: string;
    requestFingerprint?: string;
    now: Date;
  },
) {
  const {
    mo,
    targetOp,
    part,
    quantity,
    sourceStockBalanceId,
    sourceWeightKg,
    sourceDeductQty,
    issueMode = 'PRIMARY_INPUT',
    operatorName,
    requestedUserId,
    notes,
    idempotencyKey,
    requestFingerprint,
    now,
  } = args;

  let source = await tx.stockBalance.findUnique({
    where: { id: sourceStockBalanceId },
    include: {
      part: { include: { unit: true } },
      warehouse: true,
      location: true,
      physicalCoil: true,
    },
  });
  if (!source) {
    throw new WipServiceError('ردیف موجودی مبدأ (sourceStockBalanceId) در پایگاه داده یافت نشد.', 404);
  }
  if (source.qualityStatus !== 'AVAILABLE') {
    throw new WipServiceError('فقط موجودی با وضعیت کیفی AVAILABLE قابل بارگذاری به خط تولید است.', 409);
  }

  const destLoc = await resolveOperationStagingLocationInTx(tx, targetOp);
  if (!destLoc) {
    throw new WipServiceError('موقعیت انبار پای کار عملیات مقصد یافت نشد.', 400);
  }

  const postingUser = await resolvePostingUser(tx, requestedUserId);
  const isWeightBasedSource = source.part.unit.code === 'KG' && source.partId !== part.id;
  const isComponentIssueOnly = issueMode === 'BOM_COMPONENT_ISSUE';

  const unitGrossKg = num(part.weightGrossKg) > 0 ? num(part.weightGrossKg) : num(part.weightNetKg) > 0 ? num(part.weightNetKg) : 1;
  const unitNetKg = num(part.weightNetKg) > 0 ? num(part.weightNetKg) : unitGrossKg;
  const srcUnitWeightKg = num(source.part.weightNetKg) > 0 ? num(source.part.weightNetKg) : (num(source.part.weightGrossKg) > 0 ? num(source.part.weightGrossKg) : 0);

  const deductQty =
    sourceDeductQty !== undefined && Number.isFinite(sourceDeductQty) && sourceDeductQty > 0
      ? round6(sourceDeductQty)
      : isWeightBasedSource
        ? (sourceWeightKg && sourceWeightKg > 0 ? sourceWeightKg : round6(quantity * unitGrossKg))
        : quantity;
  const deductWeightKg =
    sourceWeightKg !== undefined && Number.isFinite(sourceWeightKg) && sourceWeightKg > 0
      ? round6(sourceWeightKg)
      : isWeightBasedSource
        ? deductQty
        : round6(deductQty * (srcUnitWeightKg > 0 ? srcUnitWeightKg : isComponentIssueOnly ? 0 : unitNetKg));

  // Unlock MO-bound active reservations on this source material before free-balance check
  const unlockedRes = await consumeMoReservationsInTx(tx, {
    moId: mo.id,
    partId: source.partId,
    warehouseId: source.warehouseId,
    locationId: source.locationId || null,
    materialLotId: source.materialLotId || null,
    physicalCoilId: source.physicalCoilId || null,
    contractId: source.contractId || null,
    consumeQuantity: deductQty,
    consumeWeightKg: deductWeightKg,
    now,
  });
  if (unlockedRes.unlockedQty > 0) {
    source = await tx.stockBalance.findUnique({
      where: { id: sourceStockBalanceId },
      include: {
        part: { include: { unit: true } },
        warehouse: true,
        location: true,
        physicalCoil: true,
      },
    });
  }

  const WEIGHT_EPS = 0.01;
  if (num(source.quantityAvailable) + WEIGHT_EPS < deductQty) {
    throw new WipServiceError(
      `موجودی آزاد در منبع انتخابی کافی نیست. موجودی آزاد: ${num(source.quantityAvailable)} ${source.part.unit.symbol}، مقدار درخواستی: ${deductQty}.`,
      409,
    );
  }
  if (isWeightBasedSource && num(source.weightKgAvailable) + WEIGHT_EPS < deductWeightKg) {
    throw new WipServiceError(
      `وزن آزاد در منبع انتخابی کافی نیست. وزن آزاد: ${num(source.weightKgAvailable)} kg، وزن مورد نیاز: ${deductWeightKg} kg.`,
      409,
    );
  }

  const safeDeductQty = Math.min(num(source.quantityAvailable), deductQty);
  const safeDeductWeightKg = Math.min(num(source.weightKgAvailable), deductWeightKg);
  const srcAfter = await adjustStockBalance(tx, {
    partId: source.partId,
    warehouseId: source.warehouseId,
    locationId: source.locationId,
    materialLotId: source.materialLotId,
    physicalCoilId: source.physicalCoilId,
    ownership: source.ownership,
    contractId: source.contractId,
    contractNumber: source.contractNumber,
    qualityStatus: 'AVAILABLE',
    quantity: safeDeductQty,
    weightKg: safeDeductWeightKg,
    direction: -1,
    now,
  });

  if (source.physicalCoilId) {
    const liveCoil =
      source.physicalCoil ||
      (await tx.physicalCoil.findUnique({ where: { id: source.physicalCoilId } }));
    const currentCoilRem = num(liveCoil?.remainingWeightKg);
    if (liveCoil && currentCoilRem + WEIGHT_EPS < safeDeductWeightKg) {
      throw new WipServiceError(
        `مانده وزنی کویل انتخاب‌شده کافی نیست. مانده کویل: ${currentCoilRem} kg، وزن درخواستی: ${safeDeductWeightKg} kg.`,
        409,
      );
    }
    const nextCoilRemaining = Math.max(0, round6(currentCoilRem - safeDeductWeightKg));
    const coilWhereGuard: Record<string, any> = {
      id: source.physicalCoilId,
      remainingWeightKg: { gte: Math.max(0, round6(safeDeductWeightKg - WEIGHT_EPS)) },
      qualityStatus: 'AVAILABLE',
    };
    if (liveCoil?.version != null) {
      coilWhereGuard.version = liveCoil.version;
    }
    const coilRes = await tx.physicalCoil.updateMany({
      where: coilWhereGuard,
      data: {
        remainingWeightKg: nextCoilRemaining,
        physicalStatus: nextCoilRemaining <= 0.005 ? 'CONSUMED' : 'PARTIALLY_ISSUED',
        version: { increment: 1 },
      },
    });
    if (coilRes.count !== 1) {
      throw new WipServiceError('مانده کویل انتخاب‌شده هم‌زمان تغییر کرده است.', 409, true);
    }
  }

  if (source.materialLotId) {
    const dbLot =
      typeof tx.materialLot?.findUnique === 'function'
        ? await tx.materialLot.findUnique({ where: { id: source.materialLotId } })
        : null;
    if (dbLot) {
      const nextLotWeight = Math.max(0, round6(num(dbLot.remainingWeightKg) - safeDeductWeightKg));
      const nextLotStatus =
        nextLotWeight <= 0.005
          ? 'CONSUMED'
          : source.physicalCoilId
            ? 'IN_USE'
            : dbLot.status;
      await tx.materialLot.update({
        where: { id: source.materialLotId },
        data: {
          remainingWeightKg: nextLotWeight,
          ...(nextLotStatus ? { status: nextLotStatus } : {}),
        },
      });
    }
  }

  const destPartId = isComponentIssueOnly ? source.partId : part.id;
  const destUnitId = isComponentIssueOnly ? source.part.unitId : part.unitId;
  const destQty = isComponentIssueOnly ? deductQty : quantity;
  const wipCreditWeightKg = isComponentIssueOnly ? safeDeductWeightKg : round6(quantity * unitNetKg);
  const destAfter = await adjustStockBalance(tx, {
    partId: destPartId,
    warehouseId: destLoc.warehouseId,
    locationId: destLoc.id,
    materialLotId: source.materialLotId,
    physicalCoilId: source.physicalCoilId,
    ownership: source.ownership,
    contractId: source.contractId,
    contractNumber: source.contractNumber,
    qualityStatus: 'AVAILABLE',
    quantity: destQty,
    weightKg: wipCreditWeightKg,
    direction: 1,
    now,
  });

  const docNumber = `ISS-WIP-${Date.now()}-${randomUUID().slice(0, 5).toUpperCase()}`;
  const doc = await tx.inventoryDocument.create({
    data: {
      documentNumber: docNumber,
      documentType: 'ISSUE',
      documentDate: now,
      documentStatus: 'CONFIRMED',
      postingStatus: 'POSTED',
      warehouseId: source.warehouseId,
      targetWarehouseId: destLoc.warehouseId,
      referenceType: 'MANUFACTURING_ORDER',
      referenceNumber: mo.moNumber,
      createdByUserId: postingUser.id,
      postedByUserId: postingUser.id,
      postedAt: now,
      ...(idempotencyKey ? { idempotencyKey } : {}),
      ...(requestFingerprint ? { requestFingerprint } : {}),
      notes: notes || `حواله و بارگذاری مواد اولیه برای دستور ساخت ${mo.moNumber} (مرحله ${targetOp.stepNumber})`,
    },
  });

  const docLine = await tx.inventoryDocumentLine.create({
    data: {
      documentId: doc.id,
      lineNumber: 1,
      partId: source.partId,
      materialLotId: source.materialLotId,
      physicalCoilId: source.physicalCoilId,
      productionOperationId: targetOp.id,
      locationId: source.locationId,
      targetLocationId: destLoc.id,
      quantity: deductQty,
      unitId: source.part.unitId,
      weightKg: safeDeductWeightKg,
      ownership: source.ownership,
      contractId: source.contractId,
      contractNumber: source.contractNumber,
      qualityStatus: 'AVAILABLE',
      notes: notes || `بارگذاری به مرحله ${targetOp.stepNumber}`,
    },
  });

  if (source.physicalCoilId && typeof tx.coilIssueReturnRecord?.create === 'function') {
    await tx.coilIssueReturnRecord.create({
      data: {
        id: `CIR-WIP-${Date.now()}-${randomUUID().slice(0, 5).toUpperCase()}`,
        coilId: source.physicalCoilId,
        inventoryDocumentId: doc.id,
        contractId: source.contractId || null,
        partId: part.id,
        productionOperationId: targetOp.id,
        manufacturingOrderId: mo.id,
        documentNumber: docNumber,
        issuedWeightKg: safeDeductWeightKg,
        consumedWeightKg: 0,
        returnedWeightKg: 0,
        outstandingWeightKg: safeDeductWeightKg,
        varianceWeightKg: 0,
        status: safeDeductWeightKg <= 0.001 ? 'CONSUMED' : 'ISSUED',
        issuedAt: now,
        notes: notes || `حواله و بارگذاری مستقیم به دستور ساخت ${mo.moNumber} (مرحله ${targetOp.stepNumber})`,
      },
    });
  }

  await tx.inventoryTransaction.create({
    data: {
      transactionNumber: `${docNumber}-OUT`,
      documentId: doc.id,
      documentLineId: docLine.id,
      partId: source.partId,
      materialLotId: source.materialLotId,
      physicalCoilId: source.physicalCoilId,
      productionOperationId: targetOp.id,
      warehouseId: source.warehouseId,
      locationId: source.locationId,
      transactionType: 'OUTBOUND',
      quantity: deductQty,
      quantitySigned: -deductQty,
      unitId: source.part.unitId,
      weightKg: safeDeductWeightKg,
      weightKgSigned: -safeDeductWeightKg,
      ownership: source.ownership,
      contractId: source.contractId,
      contractNumber: source.contractNumber,
      qualityStatus: 'AVAILABLE',
      balanceAfter: srcAfter.quantityAfter,
      balanceKgAfter: srcAfter.weightAfter,
      transactionDate: now,
      postingStatus: 'POSTED',
      createdByUserId: postingUser.id,
      manufacturingOrderId: mo.id,
    },
  });

  await tx.inventoryTransaction.create({
    data: {
      transactionNumber: `${docNumber}-IN`,
      documentId: doc.id,
      documentLineId: docLine.id,
      partId: destPartId,
      materialLotId: source.materialLotId,
      physicalCoilId: source.physicalCoilId,
      productionOperationId: targetOp.id,
      warehouseId: destLoc.warehouseId,
      locationId: destLoc.id,
      transactionType: 'INBOUND',
      quantity: destQty,
      quantitySigned: destQty,
      unitId: destUnitId,
      weightKg: wipCreditWeightKg,
      weightKgSigned: wipCreditWeightKg,
      ownership: source.ownership,
      contractId: source.contractId,
      contractNumber: source.contractNumber,
      qualityStatus: 'AVAILABLE',
      balanceAfter: destAfter.quantityAfter,
      balanceKgAfter: destAfter.weightAfter,
      transactionDate: now,
      postingStatus: 'POSTED',
      createdByUserId: postingUser.id,
      manufacturingOrderId: mo.id,
    },
  });

  if (!isComponentIssueOnly) {
    const opCas = await tx.productionOperation.updateMany({
      where: { id: targetOp.id, version: targetOp.version },
      data: {
        waitingInputQty: { increment: quantity },
        status: targetOp.status === 'PENDING' || targetOp.status === 'COMPLETED' ? 'READY' : targetOp.status,
        lastActivityAt: now,
        version: { increment: 1 },
      },
    });
    if (opCas.count !== 1) {
      throw new WipServiceError('نسخه عملیات هدف هم‌زمان تغییر کرده است؛ بارگذاری مواد لغو شد.', 409, true);
    }

    const moCas = await tx.manufacturingOrder.updateMany({
      where: {
        id: mo.id,
        version: mo.version,
        status: { notIn: ['CANCELLED', 'CLOSED'] },
      },
      data: {
        initialInputQty: { increment: quantity },
        status: mo.status === 'PLANNED' ? 'RELEASED' : mo.status,
        version: { increment: 1 },
      },
    });
    if (moCas.count !== 1) {
      throw new WipServiceError('وضعیت یا نسخه دستور تولید هم‌زمان تغییر کرده است؛ بارگذاری مواد لغو شد.', 409, true);
    }
  } else {
    await tx.productionOperation.update({
      where: { id: targetOp.id },
      data: { lastActivityAt: now },
    });
  }

  await tx.productionActivityLog.create({
    data: {
      manufacturingOrderId: mo.id,
      moNumber: mo.moNumber,
      partId: part.id,
      productionOperationId: targetOp.id,
      stepNumber: targetOp.stepNumber,
      stepName: targetOp.stepName || targetOp.operation?.name || '',
      activityType: 'INPUT_LOAD',
      quantity,
      operatorName,
      timestamp: now,
      notes: notes || `بارگذاری از منبع ${source.part.partNumber} (${docNumber})`,
    },
  });

  return doc;
}

export async function createManufacturingOrderDb(params: {
  partId?: string;
  partCode?: string;
  partName?: string;
  routingId?: string;
  parentMoId?: string;
  parentMoNumber?: string;
  bomId?: string;
  planId?: string;
  planLineId?: string;
  targetQuantity: number;
  initialInputQuantity?: number;
  sourceStockBalanceId?: string;
  sourceWeightKg?: number;
  startDate?: string;
  dueDate?: string;
  notes?: string;
  createdBy?: string;
  createdByUserId?: string;
  stepMachineOverrides?: Array<{ stepNumber: number; machineId: string | null }>;
  stepScheduleOverrides?: Array<{ stepNumber: number; startDate?: string; endDate?: string }>;
  allowCompatibilityWarnings?: boolean;
  overrideConwipHold?: boolean;
  overrideConwipReason?: string;
  fallbackParts?: any[];
  fallbackMachines?: any[];
}) {
  const prisma = getWipPrisma();
  const targetQty = Number(params.targetQuantity);
  const initialInputQty = params.initialInputQuantity == null ? 0 : Number(params.initialInputQuantity);
  if (!Number.isFinite(targetQty) || targetQty <= 0) {
    throw new WipServiceError('تعداد هدف دستور تولید باید عددی مثبت باشد.', 400);
  }
  if (!Number.isFinite(initialInputQty) || initialInputQty < 0) {
    throw new WipServiceError('مقدار ورودی اولیه نمی‌تواند منفی باشد.', 400);
  }
  if (initialInputQty > 0 && !params.sourceStockBalanceId) {
    throw new WipServiceError(
      'ایجاد دستور تولید با موجودی ورودی غیرصفر بدون انتخاب منبع موجودی انبار (sourceStockBalanceId) مجاز نیست. مقدار ورودی را ۰ قرار دهید یا منبع موجودی را انتخاب کنید.',
      400,
    );
  }

  try {
    const createdMo = await prisma.$transaction(
      async (tx: any) => {
        const rawPartId = String(params.partId || '').trim();
        const rawPartCode = String(params.partCode || '').trim();
        const rawPartName = String(params.partName || '').trim();
        const orClauses: any[] = [];
        if (rawPartId) {
          orClauses.push({ id: rawPartId }, { partNumber: rawPartId });
        }
        if (rawPartCode) {
          orClauses.push({ partNumber: rawPartCode }, { id: rawPartCode });
        }
        if (rawPartName) {
          orClauses.push({ name: rawPartName });
        }

        let part =
          orClauses.length > 0
            ? await tx.part.findFirst({
                where: { OR: orClauses },
                include: { unit: true },
              })
            : null;

        // Fallback 1: Resolve part via the selected routingId in part_routes
        if (!part && params.routingId && typeof tx?.partRoute?.findFirst === 'function') {
          const routeWithPart = await tx.partRoute.findFirst({
            where: { id: String(params.routingId).trim() },
            include: { part: { include: { unit: true } } },
          });
          if (routeWithPart?.part) {
            part = routeWithPart.part;
          }
        }

        // Fallback 2: Auto-sync part from in-memory catalog if not yet persisted in PostgreSQL parts table
        if (!part && Array.isArray(params.fallbackParts) && params.fallbackParts.length > 0) {
          const matchedCatalogPart = params.fallbackParts.find(
            (p: any) =>
              (rawPartId && (p.id === rawPartId || p.code === rawPartId)) ||
              (rawPartCode && (p.code === rawPartCode || p.id === rawPartCode)) ||
              (rawPartName && p.name === rawPartName),
          );
          if (matchedCatalogPart && typeof tx?.unitOfMeasure?.findFirst === 'function') {
            let uom = await tx.unitOfMeasure.findFirst({
              where: { code: String(matchedCatalogPart.unit || 'PCS').toUpperCase() },
            });
            if (!uom) {
              uom = await tx.unitOfMeasure.findFirst();
            }
            if (uom) {
              part = await tx.part.create({
                data: {
                  id: matchedCatalogPart.id,
                  partNumber: String(matchedCatalogPart.code || matchedCatalogPart.id),
                  name: String(matchedCatalogPart.name || matchedCatalogPart.code),
                  category: 'FINISHED_GOOD',
                  unitId: uom.id,
                  carModel: matchedCatalogPart.carModel || null,
                  weightNetKg: Number(matchedCatalogPart.weightPerUnitKg ?? 1),
                  weightGrossKg: Number(matchedCatalogPart.weightPerUnitKg ?? 1),
                  minSafetyStock: Number(matchedCatalogPart.minStock ?? 0),
                  active: true,
                },
                include: { unit: true },
              });
            }
          }
        }

        if (!part) {
          throw new WipServiceError('قطعه انتخاب‌شده در پایگاه داده یافت نشد.', 404);
        }

        let route = params.routingId
          ? await tx.partRoute.findFirst({
              where: { id: params.routingId },
              include: {
                operations: {
                  include: { operation: true, machine: true, die: true },
                  orderBy: { stepNumber: 'asc' },
                },
              },
            })
          : null;
        if (!route || !route.operations?.length) {
          route = await tx.partRoute.findFirst({
            where: { partId: part.id, status: 'ACTIVE' },
            include: {
              operations: {
                include: { operation: true, machine: true, die: true },
                orderBy: { stepNumber: 'asc' },
              },
            },
            orderBy: [{ isDefault: 'desc' }, { createdAt: 'desc' }],
          });
        }
        if (!route || !route.operations?.length) {
          route = await tx.partRoute.findFirst({
            where: { partId: part.id },
            include: {
              operations: {
                include: { operation: true, machine: true, die: true },
                orderBy: { stepNumber: 'asc' },
              },
            },
            orderBy: [{ isDefault: 'desc' }, { createdAt: 'desc' }],
          });
        }
        if (!route || !route.operations.length) {
          throw new WipServiceError(
            `مسیر تولید فعال با عملیات مشخص برای قطعه «${part.partNumber}» در پایگاه داده یافت نشد.`,
            400,
          );
        }

        const overrideByStep = new Map<number, string | null>(
          (params.stepMachineOverrides || []).map(item => [Number(item.stepNumber), item.machineId ?? null]),
        );
        const effectiveRouteOps = [];
        for (const rOp of route.operations) {
          if (overrideByStep.has(rOp.stepNumber)) {
            const rawOverrideKey = String(overrideByStep.get(rOp.stepNumber) || '').trim();
            let overrideMachine = null;
            if (rawOverrideKey) {
              if (typeof tx?.machine?.findFirst === 'function') {
                overrideMachine = await tx.machine.findFirst({
                  where: {
                    OR: [
                      { id: rawOverrideKey },
                      { code: rawOverrideKey },
                      { code: rawOverrideKey.toUpperCase() },
                    ],
                  },
                });
              } else if (typeof tx?.machine?.findUnique === 'function') {
                overrideMachine = await tx.machine.findUnique({ where: { id: rawOverrideKey } });
              }
              if (!overrideMachine && Array.isArray(params.fallbackMachines) && typeof tx?.machine?.create === 'function') {
                const fm = params.fallbackMachines.find(
                  (m: any) =>
                    m.id === rawOverrideKey ||
                    m.code === rawOverrideKey ||
                    String(m.code || '').toUpperCase() === rawOverrideKey.toUpperCase(),
                );
                if (fm) {
                  const codeUpper = String(fm.code || fm.id).trim().toUpperCase();
                  const ptUpper = String(fm.processType || '').toUpperCase();
                  const tonnageVal = Number(fm.tonnage || 0);
                  const mappedMachineType =
                    ptUpper === 'SHEARING'
                      ? 'SHEARING_MACHINE'
                      : ptUpper === 'SPOT_WELD'
                        ? 'SPOT_WELDER'
                        : ptUpper === 'CO2_WELD'
                          ? 'CO2_WELDER'
                          : ptUpper === 'PAINTING' || ptUpper === 'PAINT'
                            ? 'PAINT_LINE'
                            : ptUpper === 'ASSEMBLY'
                              ? 'ASSEMBLY_STATION'
                              : ptUpper === 'BENDING' && tonnageVal <= 0
                                ? 'PRESS_BRAKE'
                                : tonnageVal >= 200
                                  ? 'HYDRAULIC_PRESS'
                                  : 'MECHANICAL_PRESS';
                  overrideMachine = await tx.machine.create({
                    data: {
                      id: fm.id,
                      code: codeUpper,
                      name: fm.name || codeUpper,
                      machineType: mappedMachineType as any,
                      tonnageCapacity: tonnageVal,
                      hallLocation: fm.location || 'سالن تولید',
                      status: 'ACTIVE',
                      active: true,
                    },
                  });
                }
              }
              if (overrideMachine && rOp.operationId && typeof tx?.machineCapability?.upsert === 'function') {
                await tx.machineCapability
                  .upsert({
                    where: {
                      machineId_operationId: {
                        machineId: overrideMachine.id,
                        operationId: rOp.operationId,
                      },
                    },
                    update: {},
                    create: {
                      machineId: overrideMachine.id,
                      operationId: rOp.operationId,
                      maxTonnage: overrideMachine.tonnageCapacity ?? null,
                      isPreferred: true,
                    },
                  })
                  .catch(() => {});
              }
            }
            effectiveRouteOps.push({
              ...rOp,
              machineId: overrideMachine ? overrideMachine.id : rawOverrideKey || null,
              machine: overrideMachine,
            });
          } else {
            effectiveRouteOps.push(rOp);
          }
        }

        const compatibilityCheck = await validateRouteMachineCompatibilityInTx(tx, {
          part,
          routeOperations: effectiveRouteOps,
          allowCompatibilityWarnings: params.allowCompatibilityWarnings,
        });
        if (compatibilityCheck.blockingErrors.length > 0 && !params.allowCompatibilityWarnings) {
          throw new WipServiceError(
            `عدم سازگاری ماشین و عملیات در لایه اعتبارسنجی برنامه‌ریزی ← اجرای کارگاه: ${compatibilityCheck.blockingErrors.join(' | ')}`,
            409,
          );
        }

        let resolvedParentMoId = params.parentMoId || null;
        if (resolvedParentMoId) {
          const parentMo = await tx.manufacturingOrder.findUnique({
            where: { id: resolvedParentMoId },
            select: { id: true, moNumber: true, status: true },
          });
          if (!parentMo) {
            throw new WipServiceError('دستور تولید والد انتخاب‌شده در پایگاه داده یافت نشد.', 404);
          }
          assertMoMutable(parentMo);
        } else if (params.parentMoNumber) {
          const parentMo = await tx.manufacturingOrder.findFirst({
            where: { OR: [{ moNumber: params.parentMoNumber }, { id: params.parentMoNumber }] },
            select: { id: true, moNumber: true, status: true },
          });
          if (parentMo) {
            assertMoMutable(parentMo);
            resolvedParentMoId = parentMo.id;
          }
        }

        const outputDest = await resolveOutputDestination(tx, null, part);
        const now = new Date();
        const moNumber = `MO-${now.getFullYear()}-${String(Date.now()).slice(-6)}-${randomUUID().slice(0, 3).toUpperCase()}`;
        const scheduledStartDate = params.startDate ? new Date(params.startDate) : now;
        const scheduledEndDate = params.dueDate ? new Date(params.dueDate) : new Date(now.getTime() + 7 * 86400_000);

        const stepScheduleMap = new Map<number, { startDate?: string; endDate?: string }>();
        for (const item of params.stepScheduleOverrides || []) {
          if (Number.isFinite(Number(item?.stepNumber))) {
            stepScheduleMap.set(Number(item.stepNumber), item);
          }
        }

        const opCreates = [];
        for (let idx = 0; idx < effectiveRouteOps.length; idx += 1) {
          const rOp = effectiveRouteOps[idx];
          const locCode = getLocationForProcess(rOp.operation.processType, rOp.stepNumber);
          const loc = await resolveLocationByCodeOrId(tx, locCode);
          const schedOv = stepScheduleMap.get(Number(rOp.stepNumber));
          const opStart = schedOv?.startDate && !Number.isNaN(new Date(schedOv.startDate).getTime())
            ? new Date(schedOv.startDate)
            : scheduledStartDate;
          const opEnd = schedOv?.endDate && !Number.isNaN(new Date(schedOv.endDate).getTime())
            ? new Date(schedOv.endDate)
            : scheduledEndDate;
          opCreates.push({
            operationId: rOp.operationId,
            routeOperationId: rOp.id,
            stepNumber: rOp.stepNumber,
            sequence: idx + 1,
            stepCode: rOp.stepCode,
            stepName: rOp.stepName,
            plannedMachineId: rOp.machineId || null,
            plannedDieId: rOp.dieId || null,
            plannedQty: targetQty,
            waitingInputQty: 0,
            inProgressQty: 0,
            outputGoodQty: 0,
            outputScrapQty: 0,
            outputReworkQty: 0,
            outputRejectedQty: 0,
            readyForTransferQty: 0,
            transferredQty: 0,
            warehouseLocationCode: loc.code,
            warehouseId: loc.warehouseId,
            locationId: loc.id,
            standardCycleTimeSec: Number(rOp.standardCycleTimeSec || 0),
            scrapNormPercent: num(rOp.scrapNormPercent),
            inputPartId: rOp.inputPartId || null,
            outputPartId: rOp.outputPartId || null,
            transformationRatio:
              rOp.transformationRatio != null && num(rOp.transformationRatio) > 0
                ? num(rOp.transformationRatio)
                : null,
            status: idx === 0 ? 'READY' : 'PENDING',
            startDate: opStart,
            endDate: opEnd,
            lastActivityAt: now,
          });
        }

        const todayIsoForStatus = now.toISOString().slice(0, 10);
        const startIsoForStatus = scheduledStartDate.toISOString().slice(0, 10);
        const initialMoStatus =
          startIsoForStatus > todayIsoForStatus && !(initialInputQty > 0 && params.sourceStockBalanceId)
            ? 'PLANNED'
            : 'RELEASED';

        // PL-08: Enforce CONWIP HOLD gate per target hall before creating MO
        const moTargetHalls = new Set<string>();
        for (const rOp of effectiveRouteOps) {
          const hall = rOp.machine?.hallLocation;
          if (hall && String(hall).trim()) {
            moTargetHalls.add(String(hall).trim());
          }
        }
        if (moTargetHalls.size > 0) {
          const hallIncomingCounts = new Map<string, number>();
          for (const h of moTargetHalls) hallIncomingCounts.set(h, 1);
          await enforceConwipGateInTx(tx, {
            hallIncomingCounts,
            overrideConwipHold: Boolean(params.overrideConwipHold),
            overrideReason: params.overrideConwipReason,
            actorUserId: params.createdByUserId || null,
            actorName: params.createdBy || 'مدیر برنامه‌ریزی تولید',
            entityName: 'ManufacturingOrder',
            entityId: moNumber,
          });
        }

        const mo = await tx.manufacturingOrder.create({
          data: {
            moNumber,
            partId: part.id,
            routeId: route.id,
            planId: params.planId || null,
            planLineId: params.planLineId || null,
            targetQty,
            initialInputQty: 0,
            completedQty: 0,
            scrapQty: 0,
            totalReworkQty: 0,
            totalRejectedQty: 0,
            parentMoId: resolvedParentMoId,
            bomId: params.bomId || null,
            outputWarehouseId: outputDest.warehouseId,
            outputLocationId: outputDest.id,
            scheduledStartDate,
            scheduledEndDate,
            priority: 1,
            status: initialMoStatus,
            notes: params.notes || null,
            createdByName: params.createdBy || 'مدیر برنامه‌ریزی تولید',
            operations: { create: opCreates },
          },
          include: MO_INCLUDE,
        });

        if (initialInputQty > 0 && params.sourceStockBalanceId) {
          const firstOp = mo.operations[0];
          await performBackedMaterialLoadInTx(tx, {
            mo,
            targetOp: firstOp,
            part,
            quantity: initialInputQty,
            sourceStockBalanceId: params.sourceStockBalanceId,
            sourceWeightKg: params.sourceWeightKg,
            operatorName: params.createdBy || 'انباردار خط تولید',
            requestedUserId: params.createdByUserId,
            notes: params.notes,
            now,
          });
        }

        return tx.manufacturingOrder.findUnique({ where: { id: mo.id }, include: MO_INCLUDE });
      },
      { isolationLevel: 'Serializable', maxWait: 10000, timeout: 30000 },
    );

    await syncWipReadCacheFromPostgres();
    return mapRelationalMoToWipDto(createdMo);
  } catch (err) {
    wrapWipTxError(err);
  }
}

export async function createSubManufacturingOrdersBatchDb(params: {
  masterMoNumber?: string;
  bomId: string;
  bomAssemblyPartCode: string;
  startDate?: string;
  dueDate?: string;
  createdBy?: string;
  createdByUserId?: string;
  overrideConwipHold?: boolean;
  overrideConwipReason?: string;
  items: Array<{
    componentId?: string;
    partId?: string;
    partCode: string;
    partName?: string;
    routingId?: string;
    requiredQty: number;
    unit?: string;
    stageJoined?: number;
    sourceStockBalanceId?: string;
    sourceWeightKg?: number;
  }>;
}) {
  const prisma = getWipPrisma();
  if (!Array.isArray(params.items) || params.items.length === 0) {
    throw new WipServiceError('فهرست زیرقطعات برای صدور دستورات ساخت فرعی خالی است.', 400);
  }

  try {
    const createdRows = await prisma.$transaction(
      async (tx: any) => {
        const masterRef = String(params.masterMoNumber || '').trim();
        let parentMo: any = null;
        if (masterRef) {
          parentMo = await tx.manufacturingOrder.findFirst({
            where: { OR: [{ moNumber: masterRef }, { id: masterRef }] },
            select: { id: true, moNumber: true, status: true },
          });
          if (parentMo) {
            assertMoMutable(parentMo);
          }
        }

        const now = new Date();
        const scheduledStartDate = params.startDate ? new Date(params.startDate) : now;
        const scheduledEndDate = params.dueDate
          ? new Date(params.dueDate)
          : new Date(now.getTime() + 5 * 86400_000);

        const batchResults: Array<{
          item: (typeof params.items)[number];
          mo: any;
          routeVersion: string;
        }> = [];

        for (let i = 0; i < params.items.length; i += 1) {
          const item = params.items[i];
          const reqQty = Number(item.requiredQty);
          if (!Number.isFinite(reqQty) || reqQty <= 0) {
            throw new WipServiceError(
              `تیراژ مورد نیاز برای زیرقطعه «${item.partCode}» باید عددی بزرگ‌تر از صفر باشد.`,
              400,
            );
          }

          const part = await tx.part.findFirst({
            where: {
              OR: [
                ...(item.partId ? [{ id: item.partId }] : []),
                ...(item.partCode ? [{ partNumber: item.partCode }] : []),
              ],
            },
            include: { unit: true },
          });
          if (!part) {
            throw new WipServiceError(
              `زیرقطعه «${item.partCode}» در کاتالوگ مرکزی قطعات (PostgreSQL) یافت نشد.`,
              404,
            );
          }

          const route = await tx.partRoute.findFirst({
            where: item.routingId
              ? { id: item.routingId, partId: part.id }
              : { partId: part.id, status: 'ACTIVE' },
            include: {
              operations: {
                include: { operation: true, machine: true, die: true },
                orderBy: { stepNumber: 'asc' },
              },
            },
            orderBy: [{ isDefault: 'desc' }, { createdAt: 'desc' }],
          });
          if (!route || !route.operations.length) {
            throw new WipServiceError(
              `مسیر تولید فعال با ایستگاه‌های عملیاتی برای زیرقطعه «${part.partNumber}» در پایگاه داده یافت نشد.`,
              400,
            );
          }

          const outputDest = await resolveOutputDestination(tx, null, part);
          const moNumber = `MO-${now.getFullYear()}-${String(Date.now()).slice(-6)}-${String(i + 1).padStart(2, '0')}-${randomUUID().slice(0, 3).toUpperCase()}`;

          const opCreates = [];
          for (let idx = 0; idx < route.operations.length; idx += 1) {
            const rOp = route.operations[idx];
            const locCode = getLocationForProcess(rOp.operation.processType, rOp.stepNumber);
            const loc = await resolveLocationByCodeOrId(tx, locCode);
            opCreates.push({
              operationId: rOp.operationId,
              routeOperationId: rOp.id,
              stepNumber: rOp.stepNumber,
              sequence: idx + 1,
              stepCode: rOp.stepCode,
              stepName: rOp.stepName,
              plannedMachineId: rOp.machineId || null,
              plannedDieId: rOp.dieId || null,
              plannedQty: reqQty,
              waitingInputQty: 0,
              inProgressQty: 0,
              outputGoodQty: 0,
              outputScrapQty: 0,
              outputReworkQty: 0,
              outputRejectedQty: 0,
              readyForTransferQty: 0,
              transferredQty: 0,
              warehouseLocationCode: loc.code,
              warehouseId: loc.warehouseId,
              locationId: loc.id,
              standardCycleTimeSec: Number(rOp.standardCycleTimeSec || 0),
              scrapNormPercent: num(rOp.scrapNormPercent),
              inputPartId: rOp.inputPartId || null,
              outputPartId: rOp.outputPartId || null,
              transformationRatio:
                rOp.transformationRatio != null && num(rOp.transformationRatio) > 0
                  ? num(rOp.transformationRatio)
                  : null,
              status: idx === 0 ? 'READY' : 'PENDING',
              lastActivityAt: now,
            });
          }

          // PL-08: Enforce CONWIP HOLD gate for Sub-MO target halls
          const subMoHalls = new Set<string>();
          for (const rOp of route.operations) {
            const hall = rOp.machine?.hallLocation;
            if (hall && String(hall).trim()) subMoHalls.add(String(hall).trim());
          }
          if (subMoHalls.size > 0) {
            const hallIncomingCounts = new Map<string, number>();
            for (const h of subMoHalls) hallIncomingCounts.set(h, 1);
            await enforceConwipGateInTx(tx, {
              hallIncomingCounts,
              overrideConwipHold: Boolean(params.overrideConwipHold),
              overrideReason: params.overrideConwipReason,
              actorUserId: params.createdByUserId || null,
              actorName: params.createdBy || 'موتور انفجار BOM (SAP PP)',
              entityName: 'ManufacturingOrder',
              entityId: moNumber,
            });
          }

          const createdMo = await tx.manufacturingOrder.create({
            data: {
              moNumber,
              partId: part.id,
              routeId: route.id,
              targetQty: reqQty,
              initialInputQty: 0,
              completedQty: 0,
              scrapQty: 0,
              totalReworkQty: 0,
              totalRejectedQty: 0,
              parentMoId: parentMo?.id || null,
              bomId: params.bomId || null,
              outputWarehouseId: outputDest.warehouseId,
              outputLocationId: outputDest.id,
              scheduledStartDate,
              scheduledEndDate,
              priority: 1,
              status: 'RELEASED',
              notes: `دستور ساخت فرعی (Sub-MO) منشعب از BOM «${params.bomAssemblyPartCode}» و دستور کار اصلی ${masterRef || parentMo?.moNumber || '-'}`,
              createdByName: params.createdBy || 'موتور انفجار BOM (SAP PP)',
              operations: { create: opCreates },
            },
            include: MO_INCLUDE,
          });

          if (item.sourceStockBalanceId) {
            const firstOp = createdMo.operations[0];
            await performBackedMaterialLoadInTx(tx, {
              mo: createdMo,
              targetOp: firstOp,
              part,
              quantity: reqQty,
              sourceStockBalanceId: item.sourceStockBalanceId,
              sourceWeightKg: item.sourceWeightKg,
              operatorName: params.createdBy || 'موتور انفجار BOM (SAP PP)',
              requestedUserId: params.createdByUserId,
              notes: `بارگذاری اولیه خودکار Sub-MO ${moNumber}`,
              now,
            });
          }

          const hydrated = await tx.manufacturingOrder.findUnique({
            where: { id: createdMo.id },
            include: MO_INCLUDE,
          });
          batchResults.push({
            item,
            mo: hydrated,
            routeVersion: route.version || '1.0',
          });
        }

        return batchResults;
      },
      { isolationLevel: 'Serializable', maxWait: 10000, timeout: 30000 },
    );

    await syncWipReadCacheFromPostgres();
    return createdRows.map((entry: any) => {
      const dto = mapRelationalMoToWipDto(entry.mo);
      return {
        moId: dto.id,
        subMoNumber: dto.moNumber,
        masterMoNumber: String(params.masterMoNumber || '').trim(),
        parentMoId: dto.parentMoId || null,
        componentPartCode: dto.partCode,
        componentPartName: dto.partName,
        requiredQty: entry.item.requiredQty,
        unit: entry.item.unit || entry.mo.part?.unit?.code || 'PCS',
        stageJoined: entry.item.stageJoined || 30,
        routingId: dto.routingId,
        routingVersion: entry.routeVersion,
        operationsCount: dto.operations.length,
        operations: dto.operations.map(op => ({
          stepNumber: op.stepNumber,
          stepCode: op.stepCode,
          stepName: op.stepName,
          machineName: op.machineName,
        })),
        status: dto.status,
        createdAt: dto.createdAt,
      };
    });
  } catch (err) {
    wrapWipTxError(err);
  }
}

export async function loadMaterialIntoMoDb(params: {
  moId: string;
  operationId?: string;
  quantity: number;
  sourceStockBalanceId?: string;
  sourceWeightKg?: number;
  sourceDeductQty?: number;
  issueMode?: 'PRIMARY_INPUT' | 'BOM_COMPONENT_ISSUE';
  bomComponentId?: string;
  operatorName?: string;
  createdByUserId?: string;
  notes?: string;
  expectedVersion?: number;
  idempotencyKey?: string;
}) {
  const prisma = getWipPrisma();
  const qty = Number(params.quantity);
  if (!Number.isFinite(qty) || qty <= 0) {
    throw new WipServiceError('مقدار بارگذاری مواد باید عددی مثبت باشد.', 400);
  }
  if (!params.sourceStockBalanceId || !params.sourceStockBalanceId.trim()) {
    throw new WipServiceError(
      'برای بارگذاری مواد به دستور ساخت، انتخاب ردیف موجودی مبدأ از انبار (sourceStockBalanceId) الزامی است.',
      400,
    );
  }
  const cleanIdempotencyKey = params.idempotencyKey?.trim() || undefined;
  if (cleanIdempotencyKey && (cleanIdempotencyKey.length < 8 || cleanIdempotencyKey.length > 160)) {
    throw new WipServiceError('کلید یکتای بارگذاری مواد (idempotencyKey) باید بین ۸ تا ۱۶۰ کاراکتر باشد.', 400);
  }
  const requestFingerprint = cleanIdempotencyKey
    ? createHash('sha256')
        .update(
          JSON.stringify({
            op: 'MO_LOAD_MATERIAL',
            moId: params.moId,
            operationId: params.operationId || null,
            quantity: qty,
            sourceStockBalanceId: params.sourceStockBalanceId.trim(),
            sourceWeightKg: params.sourceWeightKg ?? null,
            sourceDeductQty: params.sourceDeductQty ?? null,
            issueMode: params.issueMode || 'PRIMARY_INPUT',
          }),
        )
        .digest('hex')
    : undefined;

  try {
    const updatedMo = await prisma.$transaction(
      async (tx: any) => {
        if (cleanIdempotencyKey) {
          const existingByKey = await tx.inventoryDocument.findUnique({
            where: { idempotencyKey: cleanIdempotencyKey },
          });
          if (existingByKey) {
            if (existingByKey.requestFingerprint && existingByKey.requestFingerprint !== requestFingerprint) {
              throw new WipServiceError(
                `کلید یکتای بارگذاری «${cleanIdempotencyKey}» قبلاً با اطلاعات متفاوتی استفاده شده است.`,
                409,
                true,
              );
            }
            const replayMo = await tx.manufacturingOrder.findFirst({
              where: {
                OR: [
                  { id: params.moId },
                  { moNumber: params.moId },
                  ...(existingByKey.referenceNumber ? [{ moNumber: existingByKey.referenceNumber }] : []),
                ],
              },
              include: MO_INCLUDE,
            });
            if (replayMo) return replayMo;
          }
        }

        let mo = await tx.manufacturingOrder.findFirst({
          where: { OR: [{ id: params.moId }, { moNumber: params.moId }] },
          include: MO_INCLUDE,
        });
        if (!mo) {
          const link = await tx.wipManufacturingOrderLink.findUnique({
            where: { wipManufacturingOrderId: params.moId },
            select: { manufacturingOrderId: true },
          });
          if (link) {
            mo = await tx.manufacturingOrder.findUnique({
              where: { id: link.manufacturingOrderId },
              include: MO_INCLUDE,
            });
          }
        }
        if (!mo) throw new WipServiceError('دستور تولید مورد نظر یافت نشد.', 404);
        assertMoMutable(mo);

        if (params.expectedVersion != null && mo.version !== params.expectedVersion) {
          throw new WipServiceError('نسخه دستور تولید هم‌زمان تغییر کرده است؛ اطلاعات را تازه‌سازی کنید.', 409, true);
        }

        const ops = [...mo.operations].sort(
          (a: any, b: any) => (a.sequence ?? a.stepNumber) - (b.sequence ?? b.stepNumber) || a.stepNumber - b.stepNumber,
        );
        const targetOp = params.operationId
          ? ops.find((o: any) => o.id === params.operationId)
          : ops[0];
        if (!targetOp) throw new WipServiceError('مرحله عملیاتی هدف در دستور تولید یافت نشد.', 404);

        const isFirstOp = ops[0]?.id === targetOp.id;
        const isFirstOpCurrentlyEmpty =
          isFirstOp &&
          num(targetOp.waitingInputQty) <= 1e-6 &&
          num(targetOp.inProgressQty) <= 1e-6 &&
          num(targetOp.outputGoodQty) <= 1e-6 &&
          num(mo.initialInputQty) <= 1e-6;
        const requestedIssueMode = params.issueMode || (isFirstOp ? 'PRIMARY_INPUT' : 'BOM_COMPONENT_ISSUE');
        const effectiveIssueMode: 'PRIMARY_INPUT' | 'BOM_COMPONENT_ISSUE' =
          isFirstOpCurrentlyEmpty && requestedIssueMode === 'BOM_COMPONENT_ISSUE'
            ? 'PRIMARY_INPUT'
            : requestedIssueMode;

        if (effectiveIssueMode !== requestedIssueMode) {
          logWipStageDiagnostic('WARN', 'OP1_PROMOTED_TO_PRIMARY_INPUT', {
            moId: mo.id,
            moNumber: mo.moNumber,
            operationId: targetOp.id,
            stepNumber: targetOp.stepNumber,
            details: {
              requestedIssueMode,
              effectiveIssueMode,
              quantity: qty,
              sourceStockBalanceId: params.sourceStockBalanceId,
            },
          });
        }

        await performBackedMaterialLoadInTx(tx, {
          mo,
          targetOp,
          part: mo.part,
          quantity: qty,
          sourceStockBalanceId: params.sourceStockBalanceId!.trim(),
          sourceWeightKg: params.sourceWeightKg,
          sourceDeductQty: params.sourceDeductQty,
          issueMode: effectiveIssueMode,
          bomComponentId: params.bomComponentId,
          operatorName: params.operatorName || 'انباردار رول و ورق',
          requestedUserId: params.createdByUserId,
          notes: params.notes,
          idempotencyKey: cleanIdempotencyKey,
          requestFingerprint,
          now: new Date(),
        });

        return tx.manufacturingOrder.findUnique({ where: { id: mo.id }, include: MO_INCLUDE });
      },
      { isolationLevel: 'Serializable', maxWait: 10000, timeout: 30000 },
    );

    await syncWipReadCacheFromPostgres();
    return mapRelationalMoToWipDto(updatedMo);
  } catch (err) {
    wrapWipTxError(err);
  }
}

export async function registerOperationInputDb(params: {
  moId: string;
  operationId: string;
  quantity: number;
  operatorName?: string;
  machineId?: string;
  notes?: string;
  expectedVersion?: number;
}) {
  const prisma = getWipPrisma();
  const qty = Number(params.quantity);
  if (!Number.isFinite(qty) || qty <= 0) {
    throw new WipServiceError('مقدار ورودی باید عددی بزرگتر از صفر باشد.', 400);
  }

  try {
    const updatedMo = await prisma.$transaction(
      async (tx: any) => {
        const mo = await tx.manufacturingOrder.findFirst({
          where: { OR: [{ id: params.moId }, { moNumber: params.moId }] },
          include: MO_INCLUDE,
        });
        if (!mo) throw new WipServiceError('دستور تولید یافت نشد.', 404);
        assertMoMutable(mo);

        const op = mo.operations.find((o: any) => o.id === params.operationId);
        if (!op) throw new WipServiceError('مرحله عملیاتی یافت نشد.', 404);

        if (params.expectedVersion != null && op.version !== params.expectedVersion) {
          throw new WipServiceError('وضعیت این مرحله هم‌زمان تغییر کرده است؛ اطلاعات را تازه‌سازی کنید.', 409, true);
        }
        if (op.status === 'COMPLETED' || op.status === 'SKIPPED') {
          throw new WipServiceError('این مرحله قبلاً تکمیل یا رد شده است.', 409);
        }
        if (await isOperationPausedInTx(tx, op.id)) {
          throw new WipServiceError('این عملیات در وضعیت توقف (PAUSED) قرار دارد؛ ابتدا عملیات را از سر بگیرید.', 409);
        }

        const waitQty = num(op.waitingInputQty);
        if (qty > waitQty + 1e-6) {
          throw new WipServiceError(
            `موجودی در انتظار برای شروع پردازش کافی نیست. موجودی در انتظار: ${waitQty}، مقدار درخواستی: ${qty}`,
            400,
          );
        }

        const now = new Date();
        const opUpdate = await tx.productionOperation.updateMany({
          where: {
            id: op.id,
            version: op.version,
            waitingInputQty: { gte: qty },
          },
          data: {
            waitingInputQty: { decrement: qty },
            inProgressQty: { increment: qty },
            inputQty: { increment: qty },
            status: 'IN_PROGRESS',
            startDate: op.startDate || now,
            lastActivityAt: now,
            ...(params.machineId ? { plannedMachineId: params.machineId } : {}),
            version: { increment: 1 },
          },
        });
        if (opUpdate.count !== 1) {
          throw new WipServiceError('تداخل هم‌زمانی در ثبت ورودی ایستگاه رخ داد؛ دوباره تلاش کنید.', 409, true);
        }

        const moCas = await tx.manufacturingOrder.updateMany({
          where: {
            id: mo.id,
            version: mo.version,
            status: { notIn: ['CANCELLED', 'CLOSED'] },
          },
          data: {
            status: 'IN_PROGRESS',
            actualStartDate: mo.actualStartDate || now,
            version: { increment: 1 },
          },
        });
        if (moCas.count !== 1) {
          throw new WipServiceError('وضعیت یا نسخه دستور تولید هم‌زمان تغییر کرده است؛ دوباره تلاش کنید.', 409, true);
        }

        await tx.productionActivityLog.create({
          data: {
            manufacturingOrderId: mo.id,
            moNumber: mo.moNumber,
            partId: mo.partId,
            productionOperationId: op.id,
            stepNumber: op.stepNumber,
            stepName: op.stepName || op.operation?.name || '',
            activityType: 'INPUT_LOAD',
            quantity: qty,
            operatorName: params.operatorName || 'اپراتور شیفت جاری',
            machineId: params.machineId || op.plannedMachineId || null,
            timestamp: now,
            notes: params.notes || null,
          },
        });

        return tx.manufacturingOrder.findUnique({ where: { id: mo.id }, include: MO_INCLUDE });
      },
      { isolationLevel: 'Serializable', maxWait: 10000, timeout: 30000 },
    );

    await syncWipReadCacheFromPostgres();
    return mapRelationalMoToWipDto(updatedMo);
  } catch (err) {
    wrapWipTxError(err);
  }
}

export async function postWipProductionDb(input: {
  moId: string;
  operationId: string;
  idempotencyKey: string;
  relationalManufacturingOrderId?: string;
  relationalMachineId?: string;
  machineId?: string;
  shiftId: string;
  createdByUserId?: string;
  operatorUserId?: string;
  reportDate?: string;
  notes?: string;
  goodQty: number;
  scrapQty: number;
  reworkQty?: number;
  rejectedQty?: number;
  scrapReason?: string;
  operatorName?: string;
  runTimeMinutes?: number;
  downtimeMinutes?: number;
  downtimeReason?: string;
  strokeCounterStart?: number;
  strokeCounterEnd?: number;
  actualMaterialConsumedKg?: number;
  allowOverproduction?: boolean;
  autoCompleteOperation?: boolean;
  expectedVersion?: number;
}) {
  const prisma = getWipPrisma();
  const idempotencyKey = String(input.idempotencyKey || '').trim();
  if (idempotencyKey.length < 8 || idempotencyKey.length > 160) {
    throw new WipServiceError('کلید یکتای ثبت (idempotencyKey) با طول ۸ تا ۱۶۰ کاراکتر الزامی است.', 400);
  }

  const goodQty = Number(input.goodQty ?? 0);
  const scrapQty = Number(input.scrapQty ?? 0);
  const reworkQty = Number(input.reworkQty ?? 0);
  const rejectedQty = Number(input.rejectedQty ?? 0);
  for (const [lbl, val] of [
    ['goodQty', goodQty],
    ['scrapQty', scrapQty],
    ['reworkQty', reworkQty],
    ['rejectedQty', rejectedQty],
  ] as const) {
    if (!Number.isFinite(val) || val < 0) {
      throw new WipServiceError(`${lbl} باید عددی غیرمنفی و معتبر باشد.`, 400);
    }
  }
  const totalReported = round6(goodQty + scrapQty + reworkQty + rejectedQty);
  if (totalReported <= 0) {
    throw new WipServiceError('حداقل یکی از مقادیر تولید سالم، ضایعات، دوباره‌کاری یا مردودی باید بزرگتر از صفر باشد.', 400);
  }
  if (scrapQty > 0 && (!input.scrapReason || !input.scrapReason.trim())) {
    throw new WipServiceError('در صورت وجود ضایعات، انتخاب علت ضایعات الزامی است.', 400);
  }

  const runTimeMinutes = input.runTimeMinutes != null ? Number(input.runTimeMinutes) : 0;
  const downtimeMinutes = input.downtimeMinutes != null ? Number(input.downtimeMinutes) : 0;
  if (!Number.isFinite(runTimeMinutes) || runTimeMinutes < 0) {
    throw new WipServiceError('مدت کارکرد (runTimeMinutes) باید عددی غیرمنفی باشد.', 400);
  }
  if (!Number.isFinite(downtimeMinutes) || downtimeMinutes < 0) {
    throw new WipServiceError('مدت توقف (downtimeMinutes) باید عددی غیرمنفی باشد.', 400);
  }
  const downtimeReasonTrimmed = input.downtimeReason ? input.downtimeReason.trim() : '';
  if (downtimeMinutes > 0 && !downtimeReasonTrimmed) {
    throw new WipServiceError('در صورت ثبت زمان توقف، درج علت توقف الزامی است.', 400);
  }

  const strokeCounterStart =
    input.strokeCounterStart != null && input.strokeCounterStart !== ('' as any)
      ? Number(input.strokeCounterStart)
      : null;
  const strokeCounterEnd =
    input.strokeCounterEnd != null && input.strokeCounterEnd !== ('' as any)
      ? Number(input.strokeCounterEnd)
      : null;
  if (strokeCounterStart != null && (!Number.isFinite(strokeCounterStart) || strokeCounterStart < 0)) {
    throw new WipServiceError('شمارنده ضرب شروع باید عددی غیرمنفی باشد.', 400);
  }
  if (strokeCounterEnd != null && (!Number.isFinite(strokeCounterEnd) || strokeCounterEnd < 0)) {
    throw new WipServiceError('شمارنده ضرب پایان باید عددی غیرمنفی باشد.', 400);
  }
  if (strokeCounterStart != null && strokeCounterEnd != null && strokeCounterEnd < strokeCounterStart) {
    throw new WipServiceError('شمارنده ضرب پایان نمی‌تواند از شمارنده ضرب شروع کمتر باشد.', 400);
  }

  const actualMaterialConsumedKg =
    input.actualMaterialConsumedKg != null && input.actualMaterialConsumedKg !== ('' as any)
      ? Number(input.actualMaterialConsumedKg)
      : null;
  if (actualMaterialConsumedKg != null && (!Number.isFinite(actualMaterialConsumedKg) || actualMaterialConsumedKg < 0)) {
    throw new WipServiceError('مقدار مصرف واقعی مواد اولیه باید عددی غیرمنفی باشد.', 400);
  }

  const runTimeInt = Math.round(runTimeMinutes);
  const downtimeInt = Math.round(downtimeMinutes);

  try {
    const result = await prisma.$transaction(
      async (tx: any) => {
        const existingReport = await tx.productionReport.findUnique({
          where: { wipIdempotencyKey: idempotencyKey },
          select: {
            id: true,
            reportNumber: true,
            manufacturingOrderId: true,
            productionOperationId: true,
            machineId: true,
            shiftId: true,
            operatorUserId: true,
            goodQuantity: true,
            scrapQuantity: true,
            reworkQuantity: true,
            rejectedQuantity: true,
            scrapReasonText: true,
            runTimeMinutes: true,
            downtimeMinutes: true,
            downtimeReason: true,
            strokeCounterStart: true,
            strokeCounterEnd: true,
            reportDate: true,
          },
        });
        if (existingReport) {
          let payloadConflict =
            (input.operationId &&
              existingReport.productionOperationId &&
              existingReport.productionOperationId !== input.operationId) ||
            Math.abs(num(existingReport.goodQuantity) - goodQty) > 1e-6 ||
            Math.abs(num(existingReport.scrapQuantity) - scrapQty) > 1e-6 ||
            Math.abs(num(existingReport.reworkQuantity) - reworkQty) > 1e-6 ||
            Math.abs(num(existingReport.rejectedQuantity) - rejectedQty) > 1e-6 ||
            (input.runTimeMinutes != null && Number(existingReport.runTimeMinutes || 0) !== runTimeInt) ||
            (input.downtimeMinutes != null && Number(existingReport.downtimeMinutes || 0) !== downtimeInt) ||
            (input.downtimeReason != null && (existingReport.downtimeReason || '') !== downtimeReasonTrimmed);

          if (!payloadConflict && typeof tx.auditLog?.findFirst === 'function') {
            const auditRow = await tx.auditLog.findFirst({
              where: {
                entityName: 'ProductionReport',
                entityId: existingReport.id,
                action: 'SHOP_FLOOR_PRODUCTION_REPORT',
              },
            });
            const priorConsumed = auditRow?.newValues?.actualMaterialConsumedKg;
            if (priorConsumed != null || actualMaterialConsumedKg != null) {
              if (
                priorConsumed == null ||
                actualMaterialConsumedKg == null ||
                Math.abs(num(priorConsumed) - actualMaterialConsumedKg) > 1e-4
              ) {
                payloadConflict = true;
              }
            }
          }

          if (payloadConflict) {
            throw new WipServiceError(
              'کلید یکتای ثبت (idempotencyKey) قبلاً با مقادیر متفاوتی استفاده شده است.',
              409,
              true,
            );
          }

          const currentMo = await tx.manufacturingOrder.findUnique({
            where: { id: existingReport.manufacturingOrderId },
            include: MO_INCLUDE,
          });
          return { duplicate: true, report: existingReport, transactionCount: 0, mo: currentMo };
        }

        // Resolve MO natively or via identity bridge link
        let mo: any = null;
        if (input.relationalManufacturingOrderId) {
          mo = await tx.manufacturingOrder.findUnique({
            where: { id: input.relationalManufacturingOrderId },
            include: MO_INCLUDE,
          });
        }
        if (!mo) {
          mo = await tx.manufacturingOrder.findFirst({
            where: { OR: [{ id: input.moId }, { moNumber: input.moId }] },
            include: MO_INCLUDE,
          });
        }
        if (!mo) {
          const link = await tx.wipManufacturingOrderLink.findUnique({
            where: { wipManufacturingOrderId: input.moId },
            select: { manufacturingOrderId: true },
          });
          if (link) {
            mo = await tx.manufacturingOrder.findUnique({
              where: { id: link.manufacturingOrderId },
              include: MO_INCLUDE,
            });
          }
        }
        if (!mo) {
          throw new WipServiceError('دستور ساخت در پایگاه داده یافت نشد.', 404);
        }
        assertMoMutable(mo);

        // Resolve Operation natively or via operation link
        let op = mo.operations.find((o: any) => o.id === input.operationId);
        if (!op) {
          const opLink = await tx.wipOperationLink.findUnique({
            where: { wipOperationId: input.operationId },
            select: { productionOperationId: true },
          });
          if (opLink) {
            op = mo.operations.find((o: any) => o.id === opLink.productionOperationId);
          }
        }
        if (!op) {
          throw new WipServiceError('مرحله عملیاتی در دستور ساخت یافت نشد.', 404);
        }

        if (input.expectedVersion != null && op.version !== input.expectedVersion) {
          throw new WipServiceError(
            'وضعیت این مرحله هم‌زمان توسط کاربر یا فرآیند دیگری تغییر کرده است؛ لطفاً اطلاعات را تازه‌سازی کنید.',
            409,
            true,
          );
        }

        if (op.status === 'SKIPPED') {
          throw new WipServiceError('این مرحله قبلاً رد شده است و امکان ثبت گزارش جدید وجود ندارد.', 409);
        }
        const canReopenCompletedOp =
          op.status === 'COMPLETED' &&
          round6(num(op.inProgressQty) + num(op.waitingInputQty)) > 1e-6 &&
          (num(op.plannedQty) <= 0 || num(op.outputGoodQty) < num(op.plannedQty) - 1e-6);
        if (op.status === 'COMPLETED' && !canReopenCompletedOp) {
          throw new WipServiceError('این مرحله قبلاً تکمیل یا رد شده است و امکان ثبت گزارش جدید وجود ندارد.', 409);
        }
        if (await isOperationPausedInTx(tx, op.id)) {
          throw new WipServiceError(
            'این عملیات در وضعیت توقف (PAUSED) قرار دارد؛ قبل از ثبت تولید باید عملیات از سر گرفته شود.',
            409,
          );
        }

        const opsSorted = [...mo.operations].sort(
          (a: any, b: any) => (a.sequence ?? a.stepNumber) - (b.sequence ?? b.stepNumber) || a.stepNumber - b.stepNumber,
        );
        const opIndex = opsSorted.findIndex((o: any) => o.id === op.id);
        const nextOp = opIndex >= 0 && opIndex + 1 < opsSorted.length ? opsSorted[opIndex + 1] : null;

        let inProgress = num(op.inProgressQty);
        let waitingInput = num(op.waitingInputQty);
        let availableStationQty = round6(inProgress + waitingInput);

        // Self-healing check for OP-1: if material was previously issued via 261 without staging OP-1 WIP,
        // automatically recover the OP-1 waitingInputQty & staging StockBalance inside this Serializable tx.
        if (opIndex === 0 && availableStationQty + 1e-6 < totalReported) {
          const recovery = await computeRecoverableOp1StageQtyInTx(tx, mo, op);
          if (recovery.recoverableQty > 0) {
            await applyOp1StageBalanceRecoveryInTx(tx, {
              mo,
              firstOp: op,
              recoverableQty: recovery.recoverableQty,
              totalIssuedWeightKg: recovery.totalIssuedWeightKg,
              sourceOwnership: recovery.sourceOwnership,
              sourceContractId: recovery.sourceContractId,
              sourceContractNumber: recovery.sourceContractNumber,
              sourceMaterialLotId: recovery.sourceMaterialLotId,
              sourcePhysicalCoilId: recovery.sourcePhysicalCoilId,
              primaryDocumentId: recovery.primaryDocumentId,
              derivationMethod: recovery.derivationMethod,
              requestedUserId: input.operatorUserId || input.createdByUserId,
              reason: `AUTO_ON_PRODUCTION_POST (reported=${totalReported}, priorAvailable=${availableStationQty})`,
            });
            const refreshedOp = await tx.productionOperation.findUnique({
              where: { id: op.id },
              include: { operation: true, routeOperation: { include: { operation: true } }, plannedDie: true },
            });
            if (refreshedOp) {
              op.waitingInputQty = refreshedOp.waitingInputQty;
              op.inProgressQty = refreshedOp.inProgressQty;
              op.status = refreshedOp.status;
              op.version = refreshedOp.version;
            }
            const refreshedMo = await tx.manufacturingOrder.findUnique({
              where: { id: mo.id },
              select: { version: true, status: true, initialInputQty: true },
            });
            if (refreshedMo) {
              mo.version = refreshedMo.version;
              mo.status = refreshedMo.status;
              mo.initialInputQty = refreshedMo.initialInputQty;
            }
            inProgress = num(op.inProgressQty);
            waitingInput = num(op.waitingInputQty);
            availableStationQty = round6(inProgress + waitingInput);
          } else {
            logWipStageDiagnostic('WARN', 'OP1_ZERO_OR_INSUFFICIENT_BALANCE', {
              moId: mo.id,
              moNumber: mo.moNumber,
              operationId: op.id,
              stepNumber: op.stepNumber,
              details: {
                availableStationQty,
                inProgress,
                waitingInput,
                totalReported,
                issuedDocsCount: recovery.issuedDocsCount,
                coilIssuesCount: recovery.coilIssuesCount,
                planId: mo.planId || null,
                planLineId: mo.planLineId || null,
              },
            });
          }
        }

        if (op.status === 'PENDING' && availableStationQty <= 0) {
          logWipStageDiagnostic('WARN', 'OP_PENDING_ZERO_BALANCE_BLOCKED', {
            moId: mo.id,
            moNumber: mo.moNumber,
            operationId: op.id,
            stepNumber: op.stepNumber,
            details: { opIndex, status: op.status, availableStationQty, totalReported },
          });
          throw new WipServiceError(
            'عملیات هنوز آماده یا شروع نشده و موجودی در صف/پای دستگاه ندارد (قفل توالی مراحل).',
            409,
          );
        }
        if (
          !input.allowOverproduction &&
          num(op.plannedQty) > 0 &&
          round6(num(op.outputGoodQty) + goodQty) > num(op.plannedQty) + 1e-6
        ) {
          throw new WipServiceError(
            `تولید بیش از سقف برنامه‌ریزی‌شده مجاز نیست (سقف برنامه: ${num(op.plannedQty)}، تولید قبلی: ${num(op.outputGoodQty)}، اعلام فعلی: ${goodQty}).`,
            409,
          );
        }
        if (totalReported > availableStationQty + 1e-6) {
          logWipStageDiagnostic('WARN', 'REPORTED_EXCEEDS_STAGE_BALANCE', {
            moId: mo.id,
            moNumber: mo.moNumber,
            operationId: op.id,
            stepNumber: op.stepNumber,
            details: { opIndex, inProgress, waitingInput, availableStationQty, totalReported },
          });
          throw new WipServiceError(
            `مجموع قطعات اعلامی (${totalReported}) از مجموع موجودی قابل پردازش ایستگاه (پای دستگاه ${inProgress} + صف ورودی ${waitingInput} = ${availableStationQty}) بیشتر است.`,
            400,
          );
        }

        const autoConsumeFromWaiting = Math.max(0, round6(totalReported - inProgress));
        const consumeFromInProgress = round6(totalReported - autoConsumeFromWaiting);

        const effectiveMachineId = input.relationalMachineId || input.machineId || op.plannedMachineId;
        if (!effectiveMachineId) {
          throw new WipServiceError('انتخاب ماشین فعال برای ثبت گزارش تولید الزامی است.', 400);
        }
        const machine = await tx.machine.findUnique({ where: { id: effectiveMachineId } });
        if (!machine || !machine.active || machine.status !== 'ACTIVE') {
          throw new WipServiceError('ماشین انتخاب‌شده معتبر یا در وضعیت فعال (ACTIVE) نیست.', 400);
        }
        await assertMachineEligibleForOpInTx(tx, { machine, op, part: mo.part });

        const shift = await tx.shift.findUnique({ where: { id: input.shiftId } });
        if (!shift || !shift.active) {
          throw new WipServiceError('شیفت تولید انتخاب‌شده معتبر یا فعال نیست.', 400);
        }

        const postingUser = await resolvePostingUser(tx, input.operatorUserId || input.createdByUserId);
        const reportDate = input.reportDate ? new Date(input.reportDate) : new Date();
        if (Number.isNaN(reportDate.getTime())) {
          throw new WipServiceError('تاریخ گزارش نامعتبر است.', 400);
        }

        const sourceLocation = await resolveOperationStagingLocationInTx(tx, op);
        if (!sourceLocation) {
          throw new WipServiceError('موقعیت انبار مبدأ عملیات یافت نشد.', 400);
        }

        const targetLocation = nextOp
          ? await resolveOperationStagingLocationInTx(tx, nextOp)
          : await resolveOutputDestination(tx, mo, mo.part);

        if (!targetLocation) {
          throw new WipServiceError('موقعیت انبار مقصد یافت نشد.', 400);
        }

        const scrapWarehouse = scrapQty > 0
          ? await tx.warehouse.findFirst({
              where: { type: 'SCRAP', active: true },
              include: { locations: { where: { active: true }, orderBy: { code: 'asc' }, take: 1 } },
              orderBy: { code: 'asc' },
            })
          : null;
        if (scrapQty > 0 && (!scrapWarehouse || !scrapWarehouse.locations?.[0])) {
          throw new WipServiceError('یک انبار فعال از نوع SCRAP با حداقل یک موقعیت فعال برای ثبت ضایعات لازم است.', 400);
        }
        const scrapLocation = scrapWarehouse?.locations?.[0] || null;

        // Resolve Stage Input/Output Part Transformation (when null, behaves 100% identically to mo.partId)
        const stageTransform = await resolveStageTransformationPlanInTx(tx, mo, op);
        const inputPart = stageTransform.inputPart;
        const outputPart = stageTransform.outputPart;
        const inputUnitId = inputPart.unitId;
        const outputUnitId = outputPart.unitId;
        const part = mo.part;
        const unitWeightKg = num(inputPart.weightNetKg);
        const transformedGoodTotal = stageTransform.isTransformed
          ? applyTransformationRatio(goodQty, stageTransform.ratio)
          : goodQty;

        // Check MO-scoped AVAILABLE stock balances for the effective input part before committing anything
        let scopedSources = await resolveMoScopedBalancesInTx(tx, {
          moId: mo.id,
          partId: inputPart.id,
          warehouseId: sourceLocation.warehouseId,
          locationId: sourceLocation.id,
          qualityStatus: 'AVAILABLE',
        });
        let availableStockQty = scopedSources.reduce((sum: number, item) => sum + item.allowedQty, 0);
        if (availableStockQty + 1e-6 < totalReported && availableStationQty + 1e-6 >= totalReported) {
          // Strictly MO-scoped WIP stage-to-cardex reconciliation:
          // Never touches or borrows stock from any other MO. When THIS MO legitimately holds
          // availableStationQty >= totalReported at this operation (e.g., after ECN yield/target increase,
          // same-location OP10->OP20 transfer, or snapshot sync), reconcile ONLY the exact MO-scoped
          // shortfall (availableStationQty - availableStockQty) with an audited INBOUND ledger entry.
          const prevOp = opIndex > 0 ? opsSorted[opIndex - 1] : null;
          const hasUpstreamMoProof =
            (opIndex === 0 && (num(mo.initialInputQty) > 0 || availableStationQty > 0)) ||
            (opIndex > 0 && (num(prevOp?.outputGoodQty) > 0 || availableStationQty > 0));
          const shortfallQty = round6(availableStationQty - availableStockQty);
          if (hasUpstreamMoProof && shortfallQty > 1e-6) {
            const reconcileWeightKg = computePartMovementWeightKg(inputPart, shortfallQty, true);
            const existingPrimary = scopedSources[0]?.balance || null;
            const openIssueRef =
              !existingPrimary && typeof tx.coilIssueReturnRecord?.findFirst === 'function'
                ? await tx.coilIssueReturnRecord
                    .findFirst({
                      where: { manufacturingOrderId: mo.id },
                      orderBy: [{ issuedAt: 'asc' }],
                    })
                    .catch(() => null)
                : null;
            const stageOwnership =
              existingPrimary?.ownership ||
              (openIssueRef?.contractId ? 'SAPCO_SUPPLIER_OWNED' : 'COMPANY_OWNED');
            const stageContractId = existingPrimary?.contractId || openIssueRef?.contractId || null;
            const stageContractNumber = existingPrimary?.contractNumber || null;
            const stageMaterialLotId = existingPrimary?.materialLotId || null;
            const stagePhysicalCoilId = existingPrimary?.physicalCoilId || null;

            const stageAfter = await adjustStockBalance(tx, {
              partId: inputPart.id,
              warehouseId: sourceLocation.warehouseId,
              locationId: sourceLocation.id,
              materialLotId: stageMaterialLotId,
              physicalCoilId: stagePhysicalCoilId,
              ownership: stageOwnership,
              contractId: stageContractId,
              contractNumber: stageContractNumber,
              qualityStatus: 'AVAILABLE',
              quantity: shortfallQty,
              weightKg: reconcileWeightKg,
              direction: 1,
              now: reportDate,
            });
            await tx.inventoryTransaction.create({
              data: {
                transactionNumber: `TRX-WIP-STG-RECON-${mo.moNumber}-OP${op.stepNumber}-${randomUUID().slice(0, 6).toUpperCase()}`,
                partId: inputPart.id,
                materialLotId: stageMaterialLotId,
                physicalCoilId: stagePhysicalCoilId,
                productionOperationId: op.id,
                warehouseId: sourceLocation.warehouseId,
                locationId: sourceLocation.id,
                transactionType: 'INBOUND',
                quantity: shortfallQty,
                quantitySigned: shortfallQty,
                unitId: inputUnitId,
                weightKg: reconcileWeightKg,
                weightKgSigned: reconcileWeightKg,
                ownership: stageOwnership,
                contractId: stageContractId,
                contractNumber: stageContractNumber,
                qualityStatus: 'AVAILABLE',
                balanceAfter: stageAfter.quantityAfter,
                balanceKgAfter: stageAfter.weightAfter,
                transactionDate: reportDate,
                postingStatus: 'POSTED',
                createdByUserId: postingUser.id,
                manufacturingOrderId: mo.id,
              },
            });
            logWipStageDiagnostic('INFO', 'WIP_STAGE_LEDGER_AUTO_RECONCILED', {
              moId: mo.id,
              moNumber: mo.moNumber,
              operationId: op.id,
              stepNumber: op.stepNumber,
              details: {
                locationCode: sourceLocation.code,
                partId: inputPart.id,
                priorCardexQty: availableStockQty,
                availableStationQty,
                reconciledShortfallQty: shortfallQty,
                totalReported,
              },
            });
            scopedSources = await resolveMoScopedBalancesInTx(tx, {
              moId: mo.id,
              partId: inputPart.id,
              warehouseId: sourceLocation.warehouseId,
              locationId: sourceLocation.id,
              qualityStatus: 'AVAILABLE',
            });
            availableStockQty = scopedSources.reduce((sum: number, item) => sum + item.allowedQty, 0);
          }
        }
        if (availableStockQty + 1e-6 < totalReported) {
          throw new WipServiceError(
            `موجودی کاردکس متعلق به دستور ساخت ${mo.moNumber} (کد ${inputPart.partNumber || inputPart.id}) در موقعیت ${sourceLocation.code} (${availableStockQty}) از مقدار اعلام‌شده (${totalReported}) کمتر است؛ هیچ تراکنشی ثبت نشد.`,
            409,
          );
        }

        // Update Die strokes if linked
        let diePmNotice = '';
        const targetDieId = op.plannedDieId;
        const die = targetDieId
          ? await tx.die.findUnique({ where: { id: targetDieId } })
          : await tx.die.findFirst({ where: { partId: part.id, active: true }, orderBy: { code: 'asc' } });
        if (die) {
          const nextStrokes = Number(die.currentStrokes || 0) + Math.round(totalReported);
          const reachedTarget = die.totalStrokeTarget > 0 && nextStrokes >= die.totalStrokeTarget;
          await tx.die.update({
            where: { id: die.id },
            data: {
              currentStrokes: nextStrokes,
              ...(reachedTarget ? { status: 'MAINTENANCE' } : {}),
            },
          });
          if (reachedTarget) {
            diePmNotice = ` [هشدار PM قالب ${die.code}: ضربه فعلی ${nextStrokes} به حد نصاب سرویس رسید]`;
          }
        }

        // Validate explicit actualMaterialConsumedKg BEFORE committing report/ledger mutations
        let preloadedOpenIssues: any[] | null = null;
        if (typeof tx.coilIssueReturnRecord?.findMany === 'function') {
          const allMoIssues = await tx.coilIssueReturnRecord.findMany({
            where: {
              manufacturingOrderId: mo.id,
              issuedWeightKg: { gt: 0 },
            },
            orderBy: [{ issuedAt: 'asc' }, { id: 'asc' }],
          });
          const openIssues = (allMoIssues || []).filter((rec: any) => num(rec.outstandingWeightKg) > 1e-6);
          const eligibleOpIssues = openIssues.filter(
            (rec: any) => rec.productionOperationId === op.id || (!rec.productionOperationId && opIndex === 0),
          );
          preloadedOpenIssues = eligibleOpIssues;

          if (actualMaterialConsumedKg != null && actualMaterialConsumedKg > 0) {
            if ((allMoIssues || []).length > 0 && eligibleOpIssues.length === 0) {
              if (opIndex > 0) {
                throw new WipServiceError(
                  'ثبت مصرف مستقیم ماده اولیه (کویل/ورق) فقط در عملیاتی مجاز است که ماده اولیه به آن صادر شده باشد.',
                  409,
                );
              }
              throw new WipServiceError(
                'مانده کویل تحویل‌شده برای این دستور ساخت به اتمام رسیده است؛ امکان ثبت مصرف بیش از موجودی وجود ندارد.',
                409,
              );
            }
            if (eligibleOpIssues.length > 0) {
              const totalOutstandingKg = round6(
                eligibleOpIssues.reduce((s: number, r: any) => s + num(r.outstandingWeightKg), 0),
              );
              if (actualMaterialConsumedKg > totalOutstandingKg + 1e-4) {
                throw new WipServiceError(
                  `مصرف واقعی ماده اولیه (${actualMaterialConsumedKg} کیلوگرم) از مانده تحویل‌شده پای خط (${totalOutstandingKg} کیلوگرم) بیشتر است.`,
                  409,
                );
              }
            }
          }
        }

        const reportNumber = `PR-WIP-${Date.now()}-${randomUUID().slice(0, 6).toUpperCase()}`;
        const report = await tx.productionReport.create({
          data: {
            reportNumber,
            manufacturingOrderId: mo.id,
            productionOperationId: op.id,
            machineId: effectiveMachineId,
            dieId: die?.id || null,
            shiftId: shift.id,
            operatorUserId: postingUser.id,
            reportDate,
            strokeCounterStart: strokeCounterStart != null ? Math.round(strokeCounterStart) : null,
            strokeCounterEnd: strokeCounterEnd != null ? Math.round(strokeCounterEnd) : null,
            goodQuantity: goodQty,
            scrapQuantity: scrapQty,
            reworkQuantity: reworkQty,
            rejectedQuantity: rejectedQty,
            scrapReasonText: input.scrapReason || null,
            runTimeMinutes: runTimeInt,
            downtimeMinutes: downtimeInt,
            downtimeReason: downtimeReasonTrimmed || null,
            notes: input.notes || null,
            documentStatus: 'CONFIRMED',
            postingStatus: 'POSTED',
            wipIdempotencyKey: idempotencyKey,
          },
        });

        if (scrapQty > 0) {
          await tx.productionScrap.create({
            data: {
              productionReportId: report.id,
              productionOperationId: op.id,
              scrapReason: mapScrapReasonEnum(input.scrapReason),
              quantity: scrapQty,
              weightKg: computePartMovementWeightKg(inputPart, scrapQty, false),
              isRecoverable: false,
              notes: input.scrapReason || null,
            },
          });
        }

        // Decision #5: if consecutive operations share the EXACT same locationId & warehouseId
        // AND no stage part transformation occurs, skip artificial OUTBOUND+INBOUND on AVAILABLE balance for goodQty.
        const isSameLocationGoodTransfer =
          Boolean(nextOp) &&
          !stageTransform.isTransformed &&
          sourceLocation.id === targetLocation.id &&
          sourceLocation.warehouseId === targetLocation.warehouseId;

        let transactionIndex = 0;
        const postTxMovement = async (args: {
          base: any;
          targetPart: any;
          warehouseId: string;
          locationId: string | null;
          quantity: number;
          direction: 1 | -1;
          qualityStatus: string;
          transactionType: 'INBOUND' | 'OUTBOUND';
          overrideWeightKg?: number;
        }) => {
          if (args.quantity <= 0) return;
          const weightKg =
            args.overrideWeightKg != null
              ? round6(args.overrideWeightKg)
              : computePartMovementWeightKg(args.targetPart, args.quantity, false);
          const bal = await adjustStockBalance(tx, {
            partId: args.targetPart.id,
            warehouseId: args.warehouseId,
            locationId: args.locationId,
            materialLotId: args.base.materialLotId,
            physicalCoilId: args.base.physicalCoilId,
            ownership: args.base.ownership,
            contractId: args.base.contractId,
            contractNumber: args.base.contractNumber,
            qualityStatus: args.qualityStatus,
            quantity: args.quantity,
            weightKg,
            direction: args.direction,
            now: reportDate,
          });
          transactionIndex += 1;
          await tx.inventoryTransaction.create({
            data: {
              transactionNumber: `${reportNumber}-${String(transactionIndex).padStart(2, '0')}`,
              partId: args.targetPart.id,
              materialLotId: args.base.materialLotId,
              physicalCoilId: args.base.physicalCoilId,
              productionOperationId: op.id,
              warehouseId: args.warehouseId,
              locationId: args.locationId,
              transactionType: args.transactionType,
              quantity: args.quantity,
              quantitySigned: args.quantity * args.direction,
              unitId: args.targetPart.unitId,
              weightKg,
              weightKgSigned: round6(weightKg * args.direction),
              ownership: args.base.ownership,
              contractId: args.base.contractId,
              contractNumber: args.base.contractNumber,
              qualityStatus: args.qualityStatus,
              balanceAfter: bal.quantityAfter,
              balanceKgAfter: bal.weightAfter,
              transactionDate: reportDate,
              postingStatus: 'POSTED',
              createdByUserId: postingUser.id,
              productionReportId: report.id,
              manufacturingOrderId: mo.id,
            },
          });
        };

        const pieceConsumptionKg = num(inputPart.weightGrossKg) > 0 ? num(inputPart.weightGrossKg) : unitWeightKg;
        const coilDeltasByKey = new Map<
          string,
          { coilId: string; contractId: string | null; consumedKg: number; varianceKg: number }
        >();

        let priorFinalAutoReceiptRemainingCredit = 0;
        if (!nextOp && transformedGoodTotal > 1e-9 && typeof tx.inventoryTransaction?.findMany === 'function') {
          const priorInbounds = await tx.inventoryTransaction.findMany({
            where: {
              manufacturingOrderId: mo.id,
              partId: outputPart.id,
              transactionType: 'INBOUND',
              qualityStatus: 'AVAILABLE',
              postingStatus: 'POSTED',
              OR: [{ productionOperationId: op.id }, { documentId: { not: null } }],
            },
            select: { quantity: true },
          });
          const alreadyInWarehouseQty = round6(
            (priorInbounds || []).reduce((sum: number, row: any) => sum + num(row.quantity), 0),
          );
          const priorOpGoodConverted = stageTransform.isTransformed
            ? applyTransformationRatio(num(op.outputGoodQty), stageTransform.ratio)
            : num(op.outputGoodQty);
          const targetCumWarehouseQty = round6(priorOpGoodConverted + transformedGoodTotal);
          const neededWarehouseCredit = Math.max(0, round6(targetCumWarehouseQty - alreadyInWarehouseQty));
          priorFinalAutoReceiptRemainingCredit = Math.max(0, round6(transformedGoodTotal - neededWarehouseCredit));
        }

        let remainingToProcess = totalReported;
        let remainingGood = goodQty;
        let remainingScrap = scrapQty;
        let remainingRework = reworkQty;
        let remainingRejected = rejectedQty;
        let remainingTransformedGood = transformedGoodTotal;

        for (const scoped of scopedSources) {
          if (remainingToProcess <= 1e-9) break;
          const source = scoped.balance;
          const take = Math.min(remainingToProcess, scoped.allowedQty);
          if (take <= 1e-9) continue;

          const isLastSlice = remainingToProcess - take <= 1e-9;
          const proportional = (orig: number, rem: number) =>
            isLastSlice ? rem : Math.min(rem, round6(orig * (take / totalReported)));

          const goodSlice = proportional(goodQty, remainingGood);
          const scrapSlice = proportional(scrapQty, remainingScrap);
          const reworkSlice = proportional(reworkQty, remainingRework);
          const rejectedSlice = proportional(rejectedQty, remainingRejected);
          const transformedGoodSlice = stageTransform.isTransformed
            ? (isLastSlice
                ? remainingTransformedGood
                : Math.min(remainingTransformedGood, applyTransformationRatio(goodSlice, stageTransform.ratio)))
            : goodSlice;

          remainingGood = round6(remainingGood - goodSlice);
          remainingScrap = round6(remainingScrap - scrapSlice);
          remainingRework = round6(remainingRework - reworkSlice);
          remainingRejected = round6(remainingRejected - rejectedSlice);
          remainingTransformedGood = round6(remainingTransformedGood - transformedGoodSlice);

          if (source.physicalCoilId && pieceConsumptionKg > 0) {
            const consumedWeightDelta = round6((goodSlice + reworkSlice) * pieceConsumptionKg);
            const varianceWeightDelta = round6((scrapSlice + rejectedSlice) * pieceConsumptionKg);
            if (consumedWeightDelta > 1e-9 || varianceWeightDelta > 1e-9) {
              const deltaKey = `${source.physicalCoilId}::${source.contractId || ''}`;
              const prevDelta = coilDeltasByKey.get(deltaKey) || {
                coilId: source.physicalCoilId,
                contractId: source.contractId || null,
                consumedKg: 0,
                varianceKg: 0,
              };
              prevDelta.consumedKg = round6(prevDelta.consumedKg + consumedWeightDelta);
              prevDelta.varianceKg = round6(prevDelta.varianceKg + varianceWeightDelta);
              coilDeltasByKey.set(deltaKey, prevDelta);
            }
          }

          const outboundQty = isSameLocationGoodTransfer
            ? round6(scrapSlice + reworkSlice + rejectedSlice)
            : take;

          if (outboundQty > 1e-9) {
            await postTxMovement({
              base: source,
              targetPart: inputPart,
              warehouseId: sourceLocation.warehouseId,
              locationId: sourceLocation.id,
              quantity: outboundQty,
              direction: -1,
              qualityStatus: 'AVAILABLE',
              transactionType: 'OUTBOUND',
            });
          }

          if (!isSameLocationGoodTransfer && transformedGoodSlice > 1e-9) {
            let inboundSliceQty = transformedGoodSlice;
            if (!nextOp && priorFinalAutoReceiptRemainingCredit > 1e-9) {
              const deduct = Math.min(inboundSliceQty, priorFinalAutoReceiptRemainingCredit);
              inboundSliceQty = round6(inboundSliceQty - deduct);
              priorFinalAutoReceiptRemainingCredit = round6(priorFinalAutoReceiptRemainingCredit - deduct);
            }
            if (inboundSliceQty > 1e-9) {
              const outputWeightKg = computePartMovementWeightKg(outputPart, inboundSliceQty, false);
              const fallbackInputWeightKg = stageTransform.isTransformed
                ? computePartMovementWeightKg(inputPart, goodSlice, false)
                : outputWeightKg;
              await postTxMovement({
                base: source,
                targetPart: outputPart,
                warehouseId: targetLocation.warehouseId,
                locationId: targetLocation.id,
                quantity: inboundSliceQty,
                direction: 1,
                qualityStatus: 'AVAILABLE',
                transactionType: 'INBOUND',
                overrideWeightKg: outputWeightKg > 0 ? outputWeightKg : fallbackInputWeightKg,
              });
            }
          }
          if (scrapSlice > 1e-9 && scrapLocation) {
            await postTxMovement({
              base: source,
              targetPart: inputPart,
              warehouseId: scrapLocation.warehouseId,
              locationId: scrapLocation.id,
              quantity: scrapSlice,
              direction: 1,
              qualityStatus: 'SCRAP',
              transactionType: 'INBOUND',
            });
          }
          if (reworkSlice > 1e-9) {
            await postTxMovement({
              base: source,
              targetPart: inputPart,
              warehouseId: sourceLocation.warehouseId,
              locationId: sourceLocation.id,
              quantity: reworkSlice,
              direction: 1,
              qualityStatus: 'REWORK',
              transactionType: 'INBOUND',
            });
          }
          if (rejectedSlice > 1e-9) {
            await postTxMovement({
              base: source,
              targetPart: inputPart,
              warehouseId: sourceLocation.warehouseId,
              locationId: sourceLocation.id,
              quantity: rejectedSlice,
              direction: 1,
              qualityStatus: 'REJECTED',
              transactionType: 'INBOUND',
            });
          }

          remainingToProcess = round6(remainingToProcess - take);
        }

        if ([remainingGood, remainingScrap, remainingRework, remainingRejected].some(v => Math.abs(v) > 1e-4)) {
          throw new WipServiceError('تخصیص تراکنش‌های انبار با مقادیر گزارش تولید تراز نشد.', 500);
        }

        // Settle CoilIssueReturnRecord only for the operation that received raw-material coil issues (prevents double-counting in downstream steps)
        if (typeof tx.coilIssueReturnRecord?.findMany === 'function') {
          const eligibleOpIssues = preloadedOpenIssues ?? [];
          if (eligibleOpIssues.length > 0 && (actualMaterialConsumedKg != null || coilDeltasByKey.size > 0)) {
            const workingIssues = eligibleOpIssues.map((r: any) => ({ ...r }));

            if (actualMaterialConsumedKg != null) {
              // Explicit operator-reported actual material consumption (kg) settled strictly FIFO / contract-weighted
              const goodRatio = totalReported > 0 ? (goodQty + reworkQty) / totalReported : 1;
              let remTotalActual = round6(actualMaterialConsumedKg);
              let remConsumedTarget = round6(actualMaterialConsumedKg * goodRatio);
              let remVarianceTarget = round6(remTotalActual - remConsumedTarget);

              // Prioritize matching coils/contracts present in coilDeltasByKey, then remaining open records
              const preferredPairs = new Set(Array.from(coilDeltasByKey.keys()));
              workingIssues.sort((a: any, b: any) => {
                const aMatch = preferredPairs.has(`${a.coilId}::${a.contractId || ''}`) ? 0 : 1;
                const bMatch = preferredPairs.has(`${b.coilId}::${b.contractId || ''}`) ? 0 : 1;
                return aMatch - bMatch;
              });

              for (const rec of workingIssues) {
                if (remTotalActual <= 1e-6) break;
                const availOut = num(rec.outstandingWeightKg);
                if (availOut <= 1e-6) continue;
                const totalTake = Math.min(availOut, remTotalActual);
                const isFinalTake = remTotalActual - totalTake <= 1e-6;
                const consumeTake = isFinalTake
                  ? Math.min(totalTake, remConsumedTarget)
                  : Math.min(totalTake, round6(totalTake * goodRatio));
                const varianceTake = round6(totalTake - consumeTake);
                const nextOut = Math.max(0, round6(availOut - totalTake));
                const nextStatus =
                  nextOut <= 1e-4 ? 'CONSUMED' : rec.status === 'PARTIALLY_RETURNED' ? 'PARTIALLY_RETURNED' : 'ISSUED';

                const cirCas = await tx.coilIssueReturnRecord.updateMany({
                  where: { id: rec.id, outstandingWeightKg: rec.outstandingWeightKg },
                  data: {
                    consumedWeightKg: { increment: consumeTake },
                    varianceWeightKg: { increment: varianceTake },
                    outstandingWeightKg: nextOut,
                    status: nextStatus,
                  },
                });
                if (cirCas.count !== 1) {
                  throw new WipServiceError('رکورد مصرف کویل هم‌زمان تغییر کرده است؛ گزارش تولید لغو شد.', 409, true);
                }
                rec.outstandingWeightKg = nextOut;
                rec.status = nextStatus;
                remTotalActual = Math.max(0, round6(remTotalActual - totalTake));
                remConsumedTarget = Math.max(0, round6(remConsumedTarget - consumeTake));
                remVarianceTarget = Math.max(0, round6(remVarianceTarget - varianceTake));
              }
            } else if (coilDeltasByKey.size > 0) {
              for (const delta of coilDeltasByKey.values()) {
                let remConsumed = delta.consumedKg;
                let remVariance = delta.varianceKg;
                const matches = workingIssues
                  .filter((r: any) => r.coilId === delta.coilId && num(r.outstandingWeightKg) > 1e-6)
                  .sort((a: any, b: any) => {
                    const aExact = delta.contractId && a.contractId === delta.contractId ? 0 : 1;
                    const bExact = delta.contractId && b.contractId === delta.contractId ? 0 : 1;
                    return aExact - bExact;
                  });
                for (const rec of matches) {
                  if (remConsumed <= 1e-6 && remVariance <= 1e-6) break;
                  const availOut = num(rec.outstandingWeightKg);
                  if (availOut <= 1e-6) continue;
                  const consumeTake = Math.min(availOut, remConsumed);
                  const availAfterConsume = round6(availOut - consumeTake);
                  const varianceTake = Math.min(availAfterConsume, remVariance);
                  const totalTake = round6(consumeTake + varianceTake);
                  if (totalTake <= 1e-6) continue;
                  const nextOut = Math.max(0, round6(availOut - totalTake));
                  const nextStatus =
                    nextOut <= 1e-4 ? 'CONSUMED' : rec.status === 'PARTIALLY_RETURNED' ? 'PARTIALLY_RETURNED' : 'ISSUED';
                  const cirCas = await tx.coilIssueReturnRecord.updateMany({
                    where: { id: rec.id, outstandingWeightKg: rec.outstandingWeightKg },
                    data: {
                      consumedWeightKg: { increment: consumeTake },
                      varianceWeightKg: { increment: varianceTake },
                      outstandingWeightKg: nextOut,
                      status: nextStatus,
                    },
                  });
                  if (cirCas.count !== 1) {
                    throw new WipServiceError('رکورد مصرف کویل هم‌زمان تغییر کرده است؛ گزارش تولید لغو شد.', 409, true);
                  }
                  rec.outstandingWeightKg = nextOut;
                  rec.status = nextStatus;
                  remConsumed = Math.max(0, round6(remConsumed - consumeTake));
                  remVariance = Math.max(0, round6(remVariance - varianceTake));
                }
              }
            }
          }
        }

        const nextWaiting = round6(waitingInput - autoConsumeFromWaiting);
        const nextInProgress = round6(inProgress - consumeFromInProgress);
        const autoComplete = input.autoCompleteOperation !== false;
        const opDrained = nextWaiting <= 1e-6 && nextInProgress <= 1e-6 && num(op.readyForTransferQty) <= 1e-6;
        const nextGoodTotal = round6(num(op.outputGoodQty) + goodQty);
        const reachedPlan = num(op.plannedQty) <= 0 || nextGoodTotal >= num(op.plannedQty) - 1e-6;
        const opFinished = autoComplete && opDrained && reachedPlan;
        const nextOpStatus = opFinished
          ? 'COMPLETED'
          : autoComplete && num(op.readyForTransferQty) > 0 && nextWaiting <= 1e-6 && nextInProgress <= 1e-6
          ? 'READY'
          : 'IN_PROGRESS';

        const opCas = await tx.productionOperation.updateMany({
          where: { id: op.id, version: op.version },
          data: {
            waitingInputQty: nextWaiting,
            inProgressQty: nextInProgress,
            inputQty: { increment: autoConsumeFromWaiting },
            outputGoodQty: { increment: goodQty },
            outputScrapQty: { increment: scrapQty },
            outputReworkQty: { increment: reworkQty },
            outputRejectedQty: { increment: rejectedQty },
            transferredQty: { increment: goodQty },
            status: nextOpStatus,
            startDate: op.startDate || reportDate,
            ...(opFinished ? { endDate: reportDate } : op.status === 'COMPLETED' ? { endDate: null } : {}),
            lastActivityAt: reportDate,
            version: { increment: 1 },
          },
        });
        if (opCas.count !== 1) {
          throw new WipServiceError('نسخه عملیات هم‌زمان تغییر کرده است؛ ثبت تولید لغو شد.', 409, true);
        }

        let createdTransfer: any = null;
        const finalDestinationName =
          targetLocation.warehouse?.name ||
          (part.category === 'FINISHED_GOOD' ? 'انبار محصول نهایی' : 'انبار نیمه‌ساخته');
        if (goodQty > 0) {
          if (nextOp) {
            const nextStatusAfterTransfer =
              nextOp.status === 'PENDING'
                ? 'READY'
                : nextOp.status === 'COMPLETED'
                ? 'IN_PROGRESS'
                : nextOp.status;
            const nextOpCas = await tx.productionOperation.updateMany({
              where: { id: nextOp.id, version: nextOp.version },
              data: {
                waitingInputQty: { increment: transformedGoodTotal },
                status: nextStatusAfterTransfer,
                ...(nextOp.status === 'COMPLETED' ? { endDate: null } : {}),
                lastActivityAt: reportDate,
                version: { increment: 1 },
              },
            });
            if (nextOpCas.count !== 1) {
              throw new WipServiceError('نسخه عملیات بعدی هم‌زمان تغییر کرده است؛ ثبت تولید لغو شد.', 409, true);
            }
          }

          const transformNoteSuffix = stageTransform.isTransformed
            ? ` [تبدیل هویت قطعه: ${goodQty} ${inputPart.partNumber || inputPart.id} ← ${transformedGoodTotal} ${outputPart.partNumber || outputPart.id} با ضریب ${stageTransform.ratio}]`
            : '';

          const transferNumber = `AUTO-${mo.moNumber}-${op.stepNumber}-${Date.now()}-${randomUUID().slice(0, 4).toUpperCase()}`;
          createdTransfer = await tx.productionTransfer.create({
            data: {
              transferNumber,
              manufacturingOrderId: mo.id,
              partId: outputPart.id,
              fromStageOperationId: op.id,
              toStageOperationId: nextOp?.id || null,
              fromWarehouseId: sourceLocation.warehouseId,
              toWarehouseId: targetLocation.warehouseId,
              fromLocationId: sourceLocation.id,
              toLocationId: targetLocation.id,
              fromLocationCode: sourceLocation.code,
              toLocationCode: targetLocation.code,
              fromStepNumber: op.stepNumber,
              toStepNumber: nextOp?.stepNumber || 999,
              fromStepName: op.stepName || op.operation.name,
              toStepName: nextOp ? nextOp.stepName || nextOp.operation.name : finalDestinationName,
              quantity: transformedGoodTotal,
              unitId: outputUnitId,
              dispatchedByUserId: postingUser.id,
              dispatchedByName: input.operatorName || postingUser.fullName || 'اپراتور تولید',
              dispatchedAt: reportDate,
              receivedByUserId: postingUser.id,
              receivedByName: input.operatorName || postingUser.fullName || 'اپراتور تولید',
              receivedAt: reportDate,
              status: 'AUTO_TRANSFERRED',
              notes: (nextOp
                ? isSameLocationGoodTransfer
                  ? 'انتقال منطقی خودکار بین دو عملیات هم‌مکان (بدون جابه‌جایی فیزیکی انبار)'
                  : 'انتقال خودکار خروجی سالم به صف انتظار عملیات بعد؛ بدون تأیید دریافت'
                : `انتقال خودکار خروجی سالم به مقصد نهایی (${targetLocation.code})`) + transformNoteSuffix,
            },
          });

          await tx.productionActivityLog.create({
            data: {
              manufacturingOrderId: mo.id,
              moNumber: mo.moNumber,
              partId: outputPart.id,
              productionOperationId: op.id,
              stepNumber: op.stepNumber,
              stepName: op.stepName || op.operation.name,
              activityType: 'AUTO_TRANSFER',
              quantity: transformedGoodTotal,
              operatorName: input.operatorName || postingUser.fullName || 'اپراتور تولید',
              machineId: effectiveMachineId,
              transferId: createdTransfer.id,
              productionReportId: report.id,
              timestamp: reportDate,
              notes: (nextOp
                ? `انتقال خودکار ${transformedGoodTotal} عدد به صف انتظار ${nextOp.stepName || nextOp.operation.name}`
                : `انتقال خودکار ${transformedGoodTotal} عدد به ${finalDestinationName} (${targetLocation.code})`) + transformNoteSuffix,
            },
          });

          // Automatic Co-Product & Auto-Receipt Rule execution from Routing Step Metadata
          const routeLookupId = mo.routeId || mo.route?.id || null;
          const partRouteRecord = routeLookupId
            ? await tx.partRoute.findUnique({ where: { id: routeLookupId }, select: { notes: true } }).catch(() => null)
            : await tx.partRoute
                .findFirst({ where: { partId: part.id, isDefault: true }, select: { notes: true } })
                .catch(() => null);
          const { stepMetaByNumber } = parseStepMetaFromRouteNotes(partRouteRecord?.notes);
          const stepSharedMeta = stepMetaByNumber[Number(op.stepNumber)];
          const creditedPartIdsInReport: string[] = !nextOp ? [outputPart.id] : [];

          if (stepSharedMeta?.isSharedOperation && (stepSharedMeta.sharedPartId || stepSharedMeta.sharedPartCode)) {
            const coPart = await tx.part.findFirst({
              where: {
                OR: [
                  ...(stepSharedMeta.sharedPartId ? [{ id: stepSharedMeta.sharedPartId }] : []),
                  ...(stepSharedMeta.sharedPartCode ? [{ partNumber: stepSharedMeta.sharedPartCode }] : []),
                ],
              },
              include: { unit: true },
            });
            if (coPart && coPart.id !== part.id) {
              const coRatio =
                Number.isFinite(Number(stepSharedMeta.sharedYieldRatio)) && Number(stepSharedMeta.sharedYieldRatio) > 0
                  ? Number(stepSharedMeta.sharedYieldRatio)
                  : 1;
              const coQty = round6(goodQty * coRatio);
              const coIdempotencyKey = `COPROD-RCPT-${mo.id}-${op.id}-${report.id}`;
              const existingCoDoc = await tx.inventoryDocument.findUnique({
                where: { idempotencyKey: coIdempotencyKey },
              });
              if (coQty > 0 && !existingCoDoc) {
                const autoTargetsSameCoPart = Boolean(
                  stepSharedMeta.autoReceiptEnabled &&
                    stepSharedMeta.autoReceiptTargetType === 'CUSTOM_PART' &&
                    ((stepSharedMeta.autoReceiptPartId && stepSharedMeta.autoReceiptPartId === coPart.id) ||
                      (stepSharedMeta.autoReceiptPartCode &&
                        stepSharedMeta.autoReceiptPartCode.toLowerCase() === coPart.partNumber.toLowerCase())),
                );
                let coDestLoc: any = null;
                if (
                  autoTargetsSameCoPart &&
                  (stepSharedMeta.autoReceiptCategory === 'FINISHED_GOOD' ||
                    stepSharedMeta.autoReceiptCategory === 'WIP_PART')
                ) {
                  const desiredWhType =
                    stepSharedMeta.autoReceiptCategory === 'FINISHED_GOOD' ? 'FINISHED_GOODS' : 'WIP';
                  const warehouses = await tx.warehouse.findMany({
                    where: { type: desiredWhType, active: true },
                    include: {
                      locations: {
                        where: { active: true },
                        orderBy: { code: 'asc' },
                      },
                    },
                    orderBy: { code: 'asc' },
                  });
                  for (const wh of warehouses || []) {
                    if (wh.locations?.length) {
                      coDestLoc = { ...wh.locations[0], warehouse: wh };
                      break;
                    }
                  }
                }
                if (!coDestLoc) {
                  coDestLoc = await resolveOutputDestination(tx, null, coPart);
                }
                if (coDestLoc) {
                  const coUnitWeightKg = num(coPart.weightNetKg) > 0 ? num(coPart.weightNetKg) : num(coPart.weightGrossKg);
                  const coWeightKg = round6(coQty * coUnitWeightKg);
                  const coBalanceAfter = await adjustStockBalance(tx, {
                    partId: coPart.id,
                    warehouseId: coDestLoc.warehouseId,
                    locationId: coDestLoc.id,
                    materialLotId: null,
                    physicalCoilId: null,
                    ownership: 'COMPANY_OWNED',
                    contractId: null,
                    contractNumber: null,
                    qualityStatus: 'AVAILABLE',
                    quantity: coQty,
                    weightKg: coWeightKg,
                    direction: 1,
                    now: reportDate,
                  });
                  const coDocNumber = `RCV-COPROD-${Date.now()}-${randomUUID().slice(0, 5).toUpperCase()}`;
                  const coDoc = await tx.inventoryDocument.create({
                    data: {
                      documentNumber: coDocNumber,
                      documentType: 'RECEIPT',
                      documentDate: reportDate,
                      documentStatus: 'CONFIRMED',
                      postingStatus: 'POSTED',
                      warehouseId: coDestLoc.warehouseId,
                      referenceType: 'MANUFACTURING_ORDER',
                      referenceNumber: mo.moNumber,
                      idempotencyKey: coIdempotencyKey,
                      createdByUserId: postingUser.id,
                      postedByUserId: postingUser.id,
                      postedAt: reportDate,
                      notes: `رسید خودکار هم‌تولید (قالب ۲ کویته مرحله ${op.stepNumber}) هم‌زمان با ${mo.moNumber}`,
                    },
                  });
                  const coDocLine = await tx.inventoryDocumentLine.create({
                    data: {
                      documentId: coDoc.id,
                      lineNumber: 1,
                      partId: coPart.id,
                      productionOperationId: op.id,
                      locationId: coDestLoc.id,
                      targetLocationId: coDestLoc.id,
                      quantity: coQty,
                      unitId: coPart.unitId,
                      weightKg: coWeightKg,
                      ownership: 'COMPANY_OWNED',
                      qualityStatus: 'AVAILABLE',
                      notes: `خروجی هم‌تولید (نسبت ${coRatio}) از عملیات ${op.stepNumber} دستور ساخت ${mo.moNumber}`,
                    },
                  });
                  await tx.inventoryTransaction.create({
                    data: {
                      transactionNumber: `${coDocNumber}-IN`,
                      documentId: coDoc.id,
                      documentLineId: coDocLine.id,
                      productionOperationId: op.id,
                      transactionType: 'INBOUND',
                      partId: coPart.id,
                      warehouseId: coDestLoc.warehouseId,
                      locationId: coDestLoc.id,
                      quantity: coQty,
                      quantitySigned: coQty,
                      unitId: coPart.unitId,
                      weightKg: coWeightKg,
                      weightKgSigned: coWeightKg,
                      ownership: 'COMPANY_OWNED',
                      qualityStatus: 'AVAILABLE',
                      balanceAfter: coBalanceAfter.quantityAfter,
                      balanceKgAfter: coBalanceAfter.weightAfter,
                      postingStatus: 'POSTED',
                      createdByUserId: postingUser.id,
                      productionReportId: report.id,
                      manufacturingOrderId: mo.id,
                      transactionDate: reportDate,
                    },
                  });
                  await tx.productionActivityLog.create({
                    data: {
                      manufacturingOrderId: mo.id,
                      moNumber: mo.moNumber,
                      partId: coPart.id,
                      productionOperationId: op.id,
                      stepNumber: op.stepNumber,
                      stepName: op.stepName || op.operation.name,
                      activityType: 'AUTO_TRANSFER',
                      quantity: coQty,
                      operatorName: input.operatorName || postingUser.fullName || 'اپراتور تولید',
                      machineId: effectiveMachineId,
                      productionReportId: report.id,
                      timestamp: reportDate,
                      notes: `رسید خودکار هم‌تولید ${coQty} عدد از «${coPart.name}» (${coPart.partNumber}) به انبار (${coDestLoc.code}) — سند ${coDocNumber}`,
                    },
                  });
                  creditedPartIdsInReport.push(coPart.id);
                }
              } else if (existingCoDoc) {
                creditedPartIdsInReport.push(coPart.id);
              }
            }
          }

          if (stepSharedMeta?.autoReceiptEnabled && stepSharedMeta.autoReceiptTrigger !== 'ON_STEP_COMPLETE') {
            await executeStepAutoReceiptInTx(tx, {
              mo,
              op,
              stepMeta: stepSharedMeta,
              goodQty,
              postingUserId: postingUser.id,
              operatorName: input.operatorName || postingUser.fullName || 'اپراتور تولید',
              machineId: effectiveMachineId,
              productionReportId: report.id,
              trigger: 'ON_PRODUCTION_REPORT',
              reportDate,
              alreadyCreditedWarehouseId: !nextOp ? targetLocation.warehouseId : null,
              alreadyCreditedPartId: !nextOp ? outputPart.id : null,
              alreadyCreditedPartIds: creditedPartIdsInReport,
            });
          }
        }

        await tx.productionActivityLog.create({
          data: {
            manufacturingOrderId: mo.id,
            moNumber: mo.moNumber,
            partId: part.id,
            productionOperationId: op.id,
            stepNumber: op.stepNumber,
            stepName: op.stepName || op.operation.name,
            activityType: 'PRODUCTION_RUN',
            quantity: totalReported,
            goodQty,
            scrapQty,
            reworkQty,
            rejectedQty,
            operatorName: input.operatorName || postingUser.fullName || 'اپراتور تولید',
            machineId: effectiveMachineId,
            scrapReason: input.scrapReason || null,
            productionReportId: report.id,
            timestamp: reportDate,
            notes: `${input.notes || ''}${diePmNotice}`.trim() || null,
          },
        });

        // Recompute MO totals & completion state cleanly inside same tx
        const refreshedOps = await tx.productionOperation.findMany({ where: { manufacturingOrderId: mo.id } });
        const pendingTransfersCount = await tx.productionTransfer.count({
          where: { manufacturingOrderId: mo.id, status: 'DISPATCHED' },
        });
        const newCompleted = nextOp ? num(mo.completedQty) : round6(num(mo.completedQty) + goodQty);
        const allOpsEmpty = refreshedOps.every(
          (candidate: any) =>
            num(candidate.inProgressQty) <= 1e-6 &&
            num(candidate.waitingInputQty) <= 1e-6 &&
            num(candidate.readyForTransferQty) <= 1e-6,
        );
        const moCompleted =
          autoComplete && newCompleted >= num(mo.targetQty) && pendingTransfersCount === 0 && allOpsEmpty;

        const moCas = await tx.manufacturingOrder.updateMany({
          where: {
            id: mo.id,
            version: mo.version,
            status: { notIn: ['CANCELLED', 'CLOSED'] },
          },
          data: {
            ...(nextOp ? {} : { completedQty: { increment: goodQty } }),
            scrapQty: { increment: scrapQty },
            totalReworkQty: { increment: reworkQty },
            totalRejectedQty: { increment: rejectedQty },
            status: moCompleted ? 'COMPLETED' : 'IN_PROGRESS',
            actualStartDate: mo.actualStartDate || reportDate,
            ...(moCompleted ? { actualEndDate: reportDate, closedAt: reportDate } : {}),
            version: { increment: 1 },
          },
        });
        if (moCas.count !== 1) {
          throw new WipServiceError('وضعیت یا نسخه دستور تولید هم‌زمان تغییر کرده است؛ ثبت تولید لغو شد.', 409, true);
        }

        if (moCompleted) {
          await releaseMoReservationsInTx(tx, mo.id, {
            reason: 'MO_COMPLETED',
            now: reportDate,
            prismaUserId: postingUser.id,
          });
        }

        // Sync MachineAssignment statuses cleanly (SCHEDULED -> ACTIVE, or COMPLETED on opFinished)
        if (typeof tx.machineAssignment?.findMany === 'function') {
          const openAssignments = await tx.machineAssignment.findMany({
            where: {
              productionOperationId: op.id,
              status: { in: ['SCHEDULED', 'ACTIVE'] },
            },
          });
          for (const asg of openAssignments || []) {
            const targetAsgStatus = opFinished ? 'COMPLETED' : 'ACTIVE';
            if (asg.status !== targetAsgStatus || (!asg.assignedOperatorId && postingUser.id)) {
              await tx.machineAssignment.update({
                where: { id: asg.id },
                data: {
                  status: targetAsgStatus,
                  ...(!asg.assignedOperatorId && postingUser.id ? { assignedOperatorId: postingUser.id } : {}),
                },
              });
            }
          }
        }

        // Update read-only progress on linked ProductionPlanLine / ProductionPlan (never alter plannedQty or planned dates)
        if (!nextOp && goodQty > 0 && mo.planLineId && typeof tx.productionPlanLine?.findUnique === 'function') {
          const planLine = await tx.productionPlanLine.findUnique({ where: { id: mo.planLineId } });
          if (planLine) {
            const nextProduced = round6(num(planLine.producedQty) + goodQty);
            const nextLineStatus = nextProduced >= num(planLine.plannedQty) ? 'COMPLETED' : 'IN_PROGRESS';
            await tx.productionPlanLine.update({
              where: { id: planLine.id },
              data: {
                producedQty: nextProduced,
                status: nextLineStatus,
              },
            });
            if (mo.planId && typeof tx.productionPlan?.findUnique === 'function') {
              const parentPlan = await tx.productionPlan.findUnique({
                where: { id: mo.planId },
                include: { planLines: true },
              });
              if (parentPlan && parentPlan.status !== 'CANCELLED') {
                const allLinesDone =
                  Array.isArray(parentPlan.planLines) &&
                  parentPlan.planLines.length > 0 &&
                  parentPlan.planLines.every((l: any) =>
                    l.id === planLine.id ? nextLineStatus === 'COMPLETED' : l.status === 'COMPLETED',
                  );
                const nextPlanStatus = allLinesDone ? 'COMPLETED' : 'IN_PROGRESS';
                if (parentPlan.status !== nextPlanStatus) {
                  await tx.productionPlan.update({
                    where: { id: parentPlan.id },
                    data: { status: nextPlanStatus },
                  });
                }
              }
            }
          }
        }

        if (typeof tx.auditLog?.create === 'function') {
          await tx.auditLog.create({
            data: {
              userId: postingUser.id,
              action: 'SHOP_FLOOR_PRODUCTION_REPORT',
              entityName: 'ProductionReport',
              entityId: report.id,
              newValues: {
                manufacturingOrderId: mo.id,
                productionOperationId: op.id,
                machineId: effectiveMachineId,
                shiftId: shift.id,
                goodQty,
                scrapQty,
                reworkQty,
                rejectedQty,
                runTimeMinutes: runTimeInt,
                downtimeMinutes: downtimeInt,
                downtimeReason: downtimeReasonTrimmed || null,
                actualMaterialConsumedKg,
                idempotencyKey,
              },
              timestamp: reportDate,
            },
          });
        }

        const updatedMo = await tx.manufacturingOrder.findUnique({ where: { id: mo.id }, include: MO_INCLUDE });
        return { duplicate: false, report, transactionCount: transactionIndex, mo: updatedMo };
      },
      { isolationLevel: 'Serializable', maxWait: 10000, timeout: 30000 },
    );

    await syncWipReadCacheFromPostgres();
    return {
      duplicate: result.duplicate,
      report: result.report,
      transactionCount: result.transactionCount,
      mo: result.mo ? mapRelationalMoToWipDto(result.mo) : null,
    };
  } catch (err) {
    wrapWipTxError(err);
  }
}

export async function createOperationTransferDb(params: {
  moId: string;
  fromOperationId: string;
  toOperationId: string;
  quantity: number;
  dispatchedBy?: string;
  createdByUserId?: string;
  notes?: string;
  expectedVersion?: number;
}) {
  const prisma = getWipPrisma();
  const qty = Number(params.quantity);
  if (!Number.isFinite(qty) || qty <= 0) {
    throw new WipServiceError('تعداد انتقال باید بزرگتر از صفر باشد.', 400);
  }

  try {
    const transferRow = await prisma.$transaction(
      async (tx: any) => {
        const mo = await tx.manufacturingOrder.findFirst({
          where: { OR: [{ id: params.moId }, { moNumber: params.moId }] },
          include: MO_INCLUDE,
        });
        if (!mo) throw new WipServiceError('دستور تولید یافت نشد.', 404);
        assertMoMutable(mo);

        const fromOp = mo.operations.find((o: any) => o.id === params.fromOperationId);
        if (!fromOp) throw new WipServiceError('مرحله مبدأ یافت نشد.', 404);

        if (params.expectedVersion != null && fromOp.version !== params.expectedVersion) {
          throw new WipServiceError('نسخه عملیات مبدأ هم‌زمان تغییر کرده است؛ اطلاعات را تازه‌سازی کنید.', 409, true);
        }

        if (qty > num(fromOp.readyForTransferQty) + 1e-6) {
          throw new WipServiceError(
            `موجودی آماده انتقال (${num(fromOp.readyForTransferQty)}) کمتر از مقدار درخواستی (${qty}) است.`,
            400,
          );
        }

        const fromLoc = await resolveOperationStagingLocationInTx(tx, fromOp);
        if (!fromLoc) throw new WipServiceError('موقعیت انبار مبدأ یافت نشد.', 400);

        const isFinalStore = !params.toOperationId || params.toOperationId === 'STORE-FINISHED';
        let toOp: any = null;
        let toLoc: any = null;
        if (!isFinalStore) {
          toOp = mo.operations.find((o: any) => o.id === params.toOperationId);
          if (!toOp) throw new WipServiceError('مرحله مقصد یافت نشد.', 404);
          toLoc = await resolveOperationStagingLocationInTx(tx, toOp);
        } else {
          toLoc = await resolveOutputDestination(tx, mo, mo.part);
        }
        if (!toLoc) throw new WipServiceError('موقعیت انبار مقصد یافت نشد.', 400);

        const now = new Date();
        const postingUser = await resolvePostingUser(tx, params.createdByUserId);
        const unitWeightKg = num(mo.part.weightNetKg);

        // Ensure MO was not cancelled/closed concurrently
        const moCas = await tx.manufacturingOrder.updateMany({
          where: { id: mo.id, version: mo.version, status: { notIn: ['CANCELLED', 'CLOSED'] } },
          data: { version: { increment: 1 } },
        });
        if (moCas.count !== 1) {
          throw new WipServiceError('وضعیت یا نسخه دستور تولید هم‌زمان تغییر کرده است؛ دوباره تلاش کنید.', 409, true);
        }

        // Conditional decrement on fromOp
        const opUpdate = await tx.productionOperation.updateMany({
          where: {
            id: fromOp.id,
            version: fromOp.version,
            readyForTransferQty: { gte: qty },
          },
          data: {
            readyForTransferQty: { decrement: qty },
            transferredQty: { increment: qty },
            lastActivityAt: now,
            version: { increment: 1 },
          },
        });
        if (opUpdate.count !== 1) {
          throw new WipServiceError('موجودی آماده انتقال هم‌زمان تغییر کرده است؛ دوباره تلاش کنید.', 409, true);
        }

        // Move MO-scoped stock: source AVAILABLE -> destination IN_TRANSIT
        let scopedSrcBalances = await resolveMoScopedBalancesInTx(tx, {
          moId: mo.id,
          partId: mo.partId,
          warehouseId: fromLoc.warehouseId,
          locationId: fromLoc.id,
          qualityStatus: 'AVAILABLE',
        });
        let totalAvail = scopedSrcBalances.reduce((s: number, item) => s + item.allowedQty, 0);
        if (totalAvail + 1e-6 < qty) {
          // Since fromOp already passed the conditional readyForTransferQty >= qty check for THIS MO,
          // reconcile only the exact MO-scoped cardex shortfall at fromLoc (never touching other MOs).
          const shortfallQty = round6(qty - totalAvail);
          if (shortfallQty > 1e-6) {
            const effectiveUnitWt = unitWeightKg > 0 ? unitWeightKg : num(mo.part.weightGrossKg);
            const reconcileWeightKg = round6(shortfallQty * (effectiveUnitWt > 0 ? effectiveUnitWt : 0));
            const primaryExisting = scopedSrcBalances[0]?.balance || null;
            const stageOwnership = primaryExisting?.ownership || 'COMPANY_OWNED';
            const stageAfter = await adjustStockBalance(tx, {
              partId: mo.partId,
              warehouseId: fromLoc.warehouseId,
              locationId: fromLoc.id,
              materialLotId: primaryExisting?.materialLotId || null,
              physicalCoilId: primaryExisting?.physicalCoilId || null,
              ownership: stageOwnership,
              contractId: primaryExisting?.contractId || null,
              contractNumber: primaryExisting?.contractNumber || null,
              qualityStatus: 'AVAILABLE',
              quantity: shortfallQty,
              weightKg: reconcileWeightKg,
              direction: 1,
              now,
            });
            await tx.inventoryTransaction.create({
              data: {
                transactionNumber: `TRX-WIP-TRF-RECON-${mo.moNumber}-OP${fromOp.stepNumber}-${randomUUID().slice(0, 6).toUpperCase()}`,
                partId: mo.partId,
                materialLotId: primaryExisting?.materialLotId || null,
                physicalCoilId: primaryExisting?.physicalCoilId || null,
                productionOperationId: fromOp.id,
                warehouseId: fromLoc.warehouseId,
                locationId: fromLoc.id,
                transactionType: 'INBOUND',
                quantity: shortfallQty,
                quantitySigned: shortfallQty,
                unitId: mo.part.unitId,
                weightKg: reconcileWeightKg,
                weightKgSigned: reconcileWeightKg,
                ownership: stageOwnership,
                contractId: primaryExisting?.contractId || null,
                contractNumber: primaryExisting?.contractNumber || null,
                qualityStatus: 'AVAILABLE',
                balanceAfter: stageAfter.quantityAfter,
                balanceKgAfter: stageAfter.weightAfter,
                transactionDate: now,
                postingStatus: 'POSTED',
                createdByUserId: postingUser.id,
                manufacturingOrderId: mo.id,
              },
            });
            scopedSrcBalances = await resolveMoScopedBalancesInTx(tx, {
              moId: mo.id,
              partId: mo.partId,
              warehouseId: fromLoc.warehouseId,
              locationId: fromLoc.id,
              qualityStatus: 'AVAILABLE',
            });
            totalAvail = scopedSrcBalances.reduce((s: number, item) => s + item.allowedQty, 0);
          }
        }
        if (totalAvail + 1e-6 < qty) {
          throw new WipServiceError(
            `موجودی کاردکس متعلق به دستور ساخت ${mo.moNumber} در مبدأ (${totalAvail}) برای صدور حواله انتقال (${qty}) کافی نیست.`,
            409,
          );
        }

        const transferNumber = `TRF-${now.getFullYear()}-${String(Date.now()).slice(-6)}-${randomUUID().slice(0, 3).toUpperCase()}`;
        const doc = await tx.inventoryDocument.create({
          data: {
            documentNumber: `DOC-${transferNumber}`,
            documentType: 'WIP_TRANSFER',
            documentDate: now,
            documentStatus: 'CONFIRMED',
            postingStatus: 'POSTED',
            warehouseId: fromLoc.warehouseId,
            targetWarehouseId: toLoc.warehouseId,
            referenceType: 'MANUFACTURING_ORDER',
            referenceNumber: mo.moNumber,
            createdByUserId: postingUser.id,
            postedByUserId: postingUser.id,
            postedAt: now,
            notes: params.notes || `حواله انتقال ${transferNumber} (در حال انتقال IN_TRANSIT)`,
          },
        });

        const primarySrc = scopedSrcBalances[0]?.balance;
        const docLine = await tx.inventoryDocumentLine.create({
          data: {
            documentId: doc.id,
            lineNumber: 1,
            partId: mo.partId,
            productionOperationId: fromOp.id,
            locationId: fromLoc.id,
            targetLocationId: toLoc.id,
            quantity: qty,
            unitId: mo.part.unitId,
            weightKg: round6(qty * unitWeightKg),
            ownership: primarySrc?.ownership || 'COMPANY_OWNED',
            contractId: primarySrc?.contractId || null,
            contractNumber: primarySrc?.contractNumber || null,
            qualityStatus: 'IN_TRANSIT',
            notes: params.notes || null,
          },
        });

        let remaining = qty;
        let trxIdx = 0;
        for (const scoped of scopedSrcBalances) {
          if (remaining <= 1e-9) break;
          const sb = scoped.balance;
          const take = Math.min(remaining, scoped.allowedQty);
          if (take <= 1e-9) continue;
          const takeWeight = round6(take * unitWeightKg);

          const srcAfter = await adjustStockBalance(tx, {
            partId: mo.partId,
            warehouseId: fromLoc.warehouseId,
            locationId: fromLoc.id,
            materialLotId: sb.materialLotId,
            physicalCoilId: sb.physicalCoilId,
            ownership: sb.ownership,
            contractId: sb.contractId,
            contractNumber: sb.contractNumber,
            qualityStatus: 'AVAILABLE',
            quantity: take,
            weightKg: takeWeight,
            direction: -1,
            now,
          });
          trxIdx += 1;
          await tx.inventoryTransaction.create({
            data: {
              transactionNumber: `${transferNumber}-OUT-${trxIdx}`,
              documentId: doc.id,
              documentLineId: docLine.id,
              partId: mo.partId,
              materialLotId: sb.materialLotId,
              physicalCoilId: sb.physicalCoilId,
              productionOperationId: fromOp.id,
              warehouseId: fromLoc.warehouseId,
              locationId: fromLoc.id,
              transactionType: 'TRANSFER_OUT',
              quantity: take,
              quantitySigned: -take,
              unitId: mo.part.unitId,
              weightKg: takeWeight,
              weightKgSigned: -takeWeight,
              ownership: sb.ownership,
              contractId: sb.contractId,
              contractNumber: sb.contractNumber,
              qualityStatus: 'AVAILABLE',
              balanceAfter: srcAfter.quantityAfter,
              balanceKgAfter: srcAfter.weightAfter,
              transactionDate: now,
              postingStatus: 'POSTED',
              createdByUserId: postingUser.id,
              manufacturingOrderId: mo.id,
            },
          });

          const dstAfter = await adjustStockBalance(tx, {
            partId: mo.partId,
            warehouseId: toLoc.warehouseId,
            locationId: toLoc.id,
            materialLotId: sb.materialLotId,
            physicalCoilId: sb.physicalCoilId,
            ownership: sb.ownership,
            contractId: sb.contractId,
            contractNumber: sb.contractNumber,
            qualityStatus: 'IN_TRANSIT',
            quantity: take,
            weightKg: takeWeight,
            direction: 1,
            now,
          });
          trxIdx += 1;
          await tx.inventoryTransaction.create({
            data: {
              transactionNumber: `${transferNumber}-IN-${trxIdx}`,
              documentId: doc.id,
              documentLineId: docLine.id,
              partId: mo.partId,
              materialLotId: sb.materialLotId,
              physicalCoilId: sb.physicalCoilId,
              productionOperationId: toOp?.id || fromOp.id,
              warehouseId: toLoc.warehouseId,
              locationId: toLoc.id,
              transactionType: 'TRANSFER_IN',
              quantity: take,
              quantitySigned: take,
              unitId: mo.part.unitId,
              weightKg: takeWeight,
              weightKgSigned: takeWeight,
              ownership: sb.ownership,
              contractId: sb.contractId,
              contractNumber: sb.contractNumber,
              qualityStatus: 'IN_TRANSIT',
              balanceAfter: dstAfter.quantityAfter,
              balanceKgAfter: dstAfter.weightAfter,
              transactionDate: now,
              postingStatus: 'POSTED',
              createdByUserId: postingUser.id,
              manufacturingOrderId: mo.id,
            },
          });

          remaining = round6(remaining - take);
        }

        const toStepName = toOp
          ? toOp.stepName || toOp.operation.name
          : toLoc.warehouse?.name || (mo.part.category === 'FINISHED_GOOD' ? 'انبار محصول نهایی' : 'انبار نیمه‌ساخته');
        const created = await tx.productionTransfer.create({
          data: {
            transferNumber,
            manufacturingOrderId: mo.id,
            partId: mo.partId,
            fromStageOperationId: fromOp.id,
            toStageOperationId: toOp?.id || null,
            fromWarehouseId: fromLoc.warehouseId,
            toWarehouseId: toLoc.warehouseId,
            fromLocationId: fromLoc.id,
            toLocationId: toLoc.id,
            fromLocationCode: fromLoc.code,
            toLocationCode: toLoc.code,
            fromStepNumber: fromOp.stepNumber,
            toStepNumber: toOp?.stepNumber || 999,
            fromStepName: fromOp.stepName || fromOp.operation.name,
            toStepName,
            quantity: qty,
            unitId: mo.part.unitId,
            dispatchedByUserId: postingUser.id,
            dispatchedByName: params.dispatchedBy || 'سرپرست خط تولید',
            dispatchedAt: now,
            status: 'DISPATCHED',
            inventoryDocId: doc.id,
            notes: params.notes || null,
          },
          include: {
            manufacturingOrder: { select: { id: true, moNumber: true } },
            part: { select: { id: true, partNumber: true, name: true } },
            fromWarehouse: { select: { id: true, code: true, name: true } },
            toWarehouse: { select: { id: true, code: true, name: true } },
            fromLocation: { select: { id: true, code: true } },
            toLocation: { select: { id: true, code: true } },
          },
        });

        await tx.productionActivityLog.create({
          data: {
            manufacturingOrderId: mo.id,
            moNumber: mo.moNumber,
            partId: mo.partId,
            productionOperationId: fromOp.id,
            stepNumber: fromOp.stepNumber,
            stepName: fromOp.stepName || fromOp.operation.name,
            activityType: 'TRANSFER_DISPATCH',
            quantity: qty,
            operatorName: params.dispatchedBy || 'سرپرست خط تولید',
            transferId: created.id,
            timestamp: now,
            notes: `ارسال محموله شماره ${transferNumber} به ${toStepName} (در انتظار تأیید و تحویل)`,
          },
        });

        return created;
      },
      { isolationLevel: 'Serializable', maxWait: 10000, timeout: 30000 },
    );

    await syncWipReadCacheFromPostgres();
    return mapRelationalTransferToDto(transferRow);
  } catch (err) {
    wrapWipTxError(err);
  }
}

export async function approveOperationTransferDb(params: {
  transferId: string;
  receivedBy?: string;
  createdByUserId?: string;
  notes?: string;
  expectedVersion?: number;
}) {
  const prisma = getWipPrisma();
  try {
    const transferRow = await prisma.$transaction(
      async (tx: any) => {
        const tr = await tx.productionTransfer.findFirst({
          where: { OR: [{ id: params.transferId }, { transferNumber: params.transferId }] },
          include: {
            manufacturingOrder: { include: MO_INCLUDE },
            part: { include: { unit: true } },
          },
        });
        if (!tr) throw new WipServiceError('حواله انتقال یافت نشد.', 404);
        if (tr.status !== 'DISPATCHED') {
          throw new WipServiceError('این حواله قبلاً تعیین تکلیف شده است.', 409, true);
        }
        if (params.expectedVersion != null && tr.version !== params.expectedVersion) {
          throw new WipServiceError('وضعیت این حواله هم‌زمان تغییر کرده است؛ اطلاعات را تازه‌سازی کنید.', 409, true);
        }

        const mo = tr.manufacturingOrder;
        assertMoMutable(mo);
        const qty = num(tr.quantity);
        const now = new Date();
        const postingUser = await resolvePostingUser(tx, params.createdByUserId);
        const unitWeightKg = num(tr.part.weightNetKg);

        const toOp = tr.toStageOperationId
          ? mo.operations.find((o: any) => o.id === tr.toStageOperationId)
          : null;
        const destLoc = toOp
          ? await resolveOperationStagingLocationInTx(tx, toOp)
          : tr.toLocationId
          ? await tx.warehouseLocation.findUnique({ where: { id: tr.toLocationId }, include: { warehouse: true } })
          : await resolveOutputDestination(tx, mo, tr.part);

        if (!destLoc) throw new WipServiceError('موقعیت انبار مقصد حواله یافت نشد.', 400);

        // Strictly verify transfer/MO-scoped IN_TRANSIT stock BEFORE mutating any record (zero stock minting)
        const scopedInTransit = await resolveMoScopedBalancesInTx(tx, {
          moId: mo.id,
          partId: tr.partId,
          warehouseId: destLoc.warehouseId,
          locationId: destLoc.id,
          qualityStatus: 'IN_TRANSIT',
          documentId: tr.inventoryDocId || null,
        });
        const totalInTransitAvail = scopedInTransit.reduce((s: number, item) => s + item.allowedQty, 0);
        if (totalInTransitAvail + 1e-6 < qty) {
          throw new WipServiceError(
            `موجودی در راه (IN_TRANSIT) متعلق به حواله ${tr.transferNumber} در موقعیت ${destLoc.code} (${totalInTransitAvail}) برای تأیید تحویل (${qty}) کافی نیست؛ هیچ تغییری اعمال نشد.`,
            409,
            true,
          );
        }

        const trCas = await tx.productionTransfer.updateMany({
          where: { id: tr.id, status: 'DISPATCHED', version: tr.version },
          data: {
            status: 'RECEIVED',
            receivedByUserId: postingUser.id,
            receivedByName: params.receivedBy || 'سرپرست ایستگاه مقصد',
            receivedAt: now,
            notes: params.notes ? (tr.notes ? `${tr.notes} | ${params.notes}` : params.notes) : tr.notes,
            version: { increment: 1 },
          },
        });
        if (trCas.count !== 1) {
          throw new WipServiceError('این حواله هم‌زمان توسط کاربر دیگری تغییر یافته است.', 409, true);
        }

        const doc = await tx.inventoryDocument.create({
          data: {
            documentNumber: `RCV-${tr.transferNumber}-${Date.now()}`,
            documentType: 'WIP_TRANSFER',
            documentDate: now,
            documentStatus: 'CONFIRMED',
            postingStatus: 'POSTED',
            warehouseId: tr.fromWarehouseId,
            targetWarehouseId: destLoc.warehouseId,
            referenceType: 'MANUFACTURING_ORDER',
            referenceNumber: mo.moNumber,
            createdByUserId: postingUser.id,
            postedByUserId: postingUser.id,
            postedAt: now,
            notes: `تحویل قطعی حواله ${tr.transferNumber}`,
          },
        });

        const primaryInTransit = scopedInTransit[0]?.balance;
        const docLine = await tx.inventoryDocumentLine.create({
          data: {
            documentId: doc.id,
            lineNumber: 1,
            partId: tr.partId,
            productionOperationId: toOp?.id || tr.fromStageOperationId,
            locationId: tr.fromLocationId,
            targetLocationId: destLoc.id,
            quantity: qty,
            unitId: tr.part.unitId,
            weightKg: round6(qty * unitWeightKg),
            ownership: primaryInTransit?.ownership || 'COMPANY_OWNED',
            contractId: primaryInTransit?.contractId || null,
            contractNumber: primaryInTransit?.contractNumber || null,
            qualityStatus: 'AVAILABLE',
          },
        });

        let remaining = qty;
        let trxIdx = 0;
        for (const scoped of scopedInTransit) {
          if (remaining <= 1e-9) break;
          const sb = scoped.balance;
          const take = Math.min(remaining, scoped.allowedQty);
          if (take <= 1e-9) continue;
          const takeWeight = round6(take * unitWeightKg);

          const inTransitAfter = await decrementInTransitBalance(tx, { sb, take, takeWeight, now });
          trxIdx += 1;
          await tx.inventoryTransaction.create({
            data: {
              transactionNumber: `${tr.transferNumber}-REL-${trxIdx}`,
              documentId: doc.id,
              documentLineId: docLine.id,
              partId: tr.partId,
              materialLotId: sb.materialLotId,
              physicalCoilId: sb.physicalCoilId,
              productionOperationId: toOp?.id || tr.fromStageOperationId,
              warehouseId: destLoc.warehouseId,
              locationId: destLoc.id,
              transactionType: 'TRANSFER_OUT',
              quantity: take,
              quantitySigned: -take,
              unitId: tr.part.unitId,
              weightKg: takeWeight,
              weightKgSigned: -takeWeight,
              ownership: sb.ownership,
              contractId: sb.contractId,
              contractNumber: sb.contractNumber,
              qualityStatus: 'IN_TRANSIT',
              balanceAfter: inTransitAfter.quantityAfter,
              balanceKgAfter: inTransitAfter.weightAfter,
              transactionDate: now,
              postingStatus: 'POSTED',
              createdByUserId: postingUser.id,
              manufacturingOrderId: mo.id,
            },
          });

          const availAfter = await adjustStockBalance(tx, {
            partId: tr.partId,
            warehouseId: destLoc.warehouseId,
            locationId: destLoc.id,
            materialLotId: sb.materialLotId,
            physicalCoilId: sb.physicalCoilId,
            ownership: sb.ownership,
            contractId: sb.contractId,
            contractNumber: sb.contractNumber,
            qualityStatus: 'AVAILABLE',
            quantity: take,
            weightKg: takeWeight,
            direction: 1,
            now,
          });
          trxIdx += 1;
          await tx.inventoryTransaction.create({
            data: {
              transactionNumber: `${tr.transferNumber}-RCV-${trxIdx}`,
              documentId: doc.id,
              documentLineId: docLine.id,
              partId: tr.partId,
              materialLotId: sb.materialLotId,
              physicalCoilId: sb.physicalCoilId,
              productionOperationId: toOp?.id || tr.fromStageOperationId,
              warehouseId: destLoc.warehouseId,
              locationId: destLoc.id,
              transactionType: 'TRANSFER_IN',
              quantity: take,
              quantitySigned: take,
              unitId: tr.part.unitId,
              weightKg: takeWeight,
              weightKgSigned: takeWeight,
              ownership: sb.ownership,
              contractId: sb.contractId,
              contractNumber: sb.contractNumber,
              qualityStatus: 'AVAILABLE',
              balanceAfter: availAfter.quantityAfter,
              balanceKgAfter: availAfter.weightAfter,
              transactionDate: now,
              postingStatus: 'POSTED',
              createdByUserId: postingUser.id,
              manufacturingOrderId: mo.id,
            },
          });

          remaining = round6(remaining - take);
        }

        if (remaining > 1e-5) {
          throw new WipServiceError('تخصیص موجودی در راه (IN_TRANSIT) برای تأیید حواله کامل نشد.', 409, true);
        }

        if (toOp) {
          const toOpCas = await tx.productionOperation.updateMany({
            where: { id: toOp.id, version: toOp.version },
            data: {
              waitingInputQty: { increment: qty },
              status: toOp.status === 'PENDING' ? 'READY' : toOp.status,
              lastActivityAt: now,
              version: { increment: 1 },
            },
          });
          if (toOpCas.count !== 1) {
            throw new WipServiceError('نسخه عملیات مقصد هم‌زمان تغییر کرده است؛ تأیید حواله لغو شد.', 409, true);
          }

          const moCas = await tx.manufacturingOrder.updateMany({
            where: { id: mo.id, version: mo.version, status: { notIn: ['CANCELLED', 'CLOSED'] } },
            data: { version: { increment: 1 } },
          });
          if (moCas.count !== 1) {
            throw new WipServiceError('وضعیت یا نسخه دستور تولید هم‌زمان تغییر کرده است؛ تأیید حواله لغو شد.', 409, true);
          }
        } else {
          const nextCompleted = round6(num(mo.completedQty) + qty);
          const refreshedOps = await tx.productionOperation.findMany({ where: { manufacturingOrderId: mo.id } });
          const pendingCount = await tx.productionTransfer.count({
            where: { manufacturingOrderId: mo.id, status: 'DISPATCHED' },
          });
          const allEmpty = refreshedOps.every(
            (o: any) => num(o.waitingInputQty) <= 1e-6 && num(o.inProgressQty) <= 1e-6 && num(o.readyForTransferQty) <= 1e-6,
          );
          const isFinished = nextCompleted >= num(mo.targetQty) && pendingCount === 0 && allEmpty;
          const moCas = await tx.manufacturingOrder.updateMany({
            where: { id: mo.id, version: mo.version, status: { notIn: ['CANCELLED', 'CLOSED'] } },
            data: {
              completedQty: { increment: qty },
              ...(isFinished ? { status: 'COMPLETED', actualEndDate: now, closedAt: now } : {}),
              version: { increment: 1 },
            },
          });
          if (moCas.count !== 1) {
            throw new WipServiceError('وضعیت یا نسخه دستور تولید هم‌زمان تغییر کرده است؛ تأیید حواله لغو شد.', 409, true);
          }
          if (isFinished) {
            await releaseMoReservationsInTx(tx, mo.id, {
              reason: 'MO_COMPLETED',
              now,
              prismaUserId: postingUser.id,
            });
          }
        }

        await tx.productionActivityLog.create({
          data: {
            manufacturingOrderId: mo.id,
            moNumber: mo.moNumber,
            partId: tr.partId,
            productionOperationId: toOp?.id || null,
            stepNumber: tr.toStepNumber || 999,
            stepName: tr.toStepName || destLoc.warehouse?.name || 'انبار مقصد',
            activityType: 'TRANSFER_RECEIVE',
            quantity: qty,
            operatorName: params.receivedBy || 'سرپرست ایستگاه مقصد',
            transferId: tr.id,
            timestamp: now,
            notes: `تحویل قطعی حواله شماره ${tr.transferNumber} در مقصد`,
          },
        });

        return tx.productionTransfer.findUnique({
          where: { id: tr.id },
          include: {
            manufacturingOrder: { select: { id: true, moNumber: true } },
            part: { select: { id: true, partNumber: true, name: true } },
            fromWarehouse: { select: { id: true, code: true, name: true } },
            toWarehouse: { select: { id: true, code: true, name: true } },
            fromLocation: { select: { id: true, code: true } },
            toLocation: { select: { id: true, code: true } },
          },
        });
      },
      { isolationLevel: 'Serializable', maxWait: 10000, timeout: 30000 },
    );

    await syncWipReadCacheFromPostgres();
    return mapRelationalTransferToDto(transferRow);
  } catch (err) {
    wrapWipTxError(err);
  }
}

export async function rejectOperationTransferDb(params: {
  transferId: string;
  rejectedBy?: string;
  rejectionReason?: string;
  createdByUserId?: string;
  expectedVersion?: number;
}) {
  const prisma = getWipPrisma();
  try {
    const transferRow = await prisma.$transaction(
      async (tx: any) => {
        const tr = await tx.productionTransfer.findFirst({
          where: { OR: [{ id: params.transferId }, { transferNumber: params.transferId }] },
          include: {
            manufacturingOrder: { include: MO_INCLUDE },
            part: { include: { unit: true } },
          },
        });
        if (!tr) throw new WipServiceError('حواله انتقال یافت نشد.', 404);
        if (tr.status !== 'DISPATCHED') {
          throw new WipServiceError('امکان رد این حواله وجود ندارد (قبلاً تعیین تکلیف شده است).', 409, true);
        }
        if (params.expectedVersion != null && tr.version !== params.expectedVersion) {
          throw new WipServiceError('وضعیت این حواله هم‌زمان تغییر کرده است؛ اطلاعات را تازه‌سازی کنید.', 409, true);
        }

        const mo = tr.manufacturingOrder;
        assertMoMutable(mo);
        const fromOp = tr.fromStageOperationId
          ? mo.operations.find((o: any) => o.id === tr.fromStageOperationId)
          : null;
        if (!fromOp) throw new WipServiceError('مرحله مبدأ یافت نشد.', 404);

        const qty = num(tr.quantity);
        const now = new Date();
        const postingUser = await resolvePostingUser(tx, params.createdByUserId);
        const unitWeightKg = num(tr.part.weightNetKg);

        const fromLoc = await resolveOperationStagingLocationInTx(tx, fromOp);
        const toOp = tr.toStageOperationId
          ? mo.operations.find((o: any) => o.id === tr.toStageOperationId)
          : null;
        const destLoc = toOp
          ? await resolveOperationStagingLocationInTx(tx, toOp)
          : tr.toLocationId
          ? await tx.warehouseLocation.findUnique({ where: { id: tr.toLocationId }, include: { warehouse: true } })
          : await resolveOutputDestination(tx, mo, tr.part);

        if (!fromLoc || !destLoc) {
          throw new WipServiceError('موقعیت انبار مبدأ یا مقصد حواله یافت نشد.', 400);
        }

        // Strictly verify transfer/MO-scoped IN_TRANSIT stock BEFORE mutating any record (zero stock minting)
        const scopedInTransit = await resolveMoScopedBalancesInTx(tx, {
          moId: mo.id,
          partId: tr.partId,
          warehouseId: destLoc.warehouseId,
          locationId: destLoc.id,
          qualityStatus: 'IN_TRANSIT',
          documentId: tr.inventoryDocId || null,
        });
        const totalInTransitAvail = scopedInTransit.reduce((s: number, item) => s + item.allowedQty, 0);
        if (totalInTransitAvail + 1e-6 < qty) {
          throw new WipServiceError(
            `موجودی در راه (IN_TRANSIT) متعلق به حواله ${tr.transferNumber} در موقعیت ${destLoc.code} (${totalInTransitAvail}) برای رد و عودت (${qty}) کافی نیست؛ هیچ تغییری اعمال نشد.`,
            409,
            true,
          );
        }

        const trCas = await tx.productionTransfer.updateMany({
          where: { id: tr.id, status: 'DISPATCHED', version: tr.version },
          data: {
            status: 'REJECTED',
            rejectedByUserId: postingUser.id,
            rejectedByName: params.rejectedBy || 'بازرس کنترل کیفیت',
            rejectedAt: now,
            rejectionReason: params.rejectionReason || 'مغایرت تعداد یا عدم انطباق کیفی در ورودی',
            version: { increment: 1 },
          },
        });
        if (trCas.count !== 1) {
          throw new WipServiceError('این حواله هم‌زمان تغییر یافته است.', 409, true);
        }

        const fromOpCas = await tx.productionOperation.updateMany({
          where: {
            id: fromOp.id,
            version: fromOp.version,
            transferredQty: { gte: Math.max(0, qty - 1e-6) },
          },
          data: {
            readyForTransferQty: { increment: qty },
            transferredQty: { decrement: qty },
            status: fromOp.status === 'COMPLETED' ? 'READY' : fromOp.status,
            lastActivityAt: now,
            version: { increment: 1 },
          },
        });
        if (fromOpCas.count !== 1) {
          throw new WipServiceError('وضعیت یا مقدار انتقال‌یافته مرحله مبدأ هم‌زمان تغییر کرده است؛ رد حواله لغو شد.', 409, true);
        }

        const moCas = await tx.manufacturingOrder.updateMany({
          where: { id: mo.id, version: mo.version, status: { notIn: ['CANCELLED', 'CLOSED'] } },
          data: { version: { increment: 1 } },
        });
        if (moCas.count !== 1) {
          throw new WipServiceError('وضعیت یا نسخه دستور تولید هم‌زمان تغییر کرده است؛ رد حواله لغو شد.', 409, true);
        }

        const doc = await tx.inventoryDocument.create({
          data: {
            documentNumber: `REJ-${tr.transferNumber}-${Date.now()}`,
            documentType: 'WIP_TRANSFER',
            documentDate: now,
            documentStatus: 'CONFIRMED',
            postingStatus: 'POSTED',
            warehouseId: destLoc.warehouseId,
            targetWarehouseId: fromLoc.warehouseId,
            referenceType: 'MANUFACTURING_ORDER',
            referenceNumber: mo.moNumber,
            createdByUserId: postingUser.id,
            postedByUserId: postingUser.id,
            postedAt: now,
            notes: `عودت حواله ${tr.transferNumber}: ${params.rejectionReason || ''}`,
          },
        });

        const primaryInTransit = scopedInTransit[0]?.balance;
        const docLine = await tx.inventoryDocumentLine.create({
          data: {
            documentId: doc.id,
            lineNumber: 1,
            partId: tr.partId,
            productionOperationId: fromOp.id,
            locationId: destLoc.id,
            targetLocationId: fromLoc.id,
            quantity: qty,
            unitId: tr.part.unitId,
            weightKg: round6(qty * unitWeightKg),
            ownership: primaryInTransit?.ownership || 'COMPANY_OWNED',
            contractId: primaryInTransit?.contractId || null,
            contractNumber: primaryInTransit?.contractNumber || null,
            qualityStatus: 'AVAILABLE',
          },
        });

        let remaining = qty;
        let trxIdx = 0;
        for (const scoped of scopedInTransit) {
          if (remaining <= 1e-9) break;
          const sb = scoped.balance;
          const take = Math.min(remaining, scoped.allowedQty);
          if (take <= 1e-9) continue;
          const takeWeight = round6(take * unitWeightKg);

          const inTransitAfter = await decrementInTransitBalance(tx, { sb, take, takeWeight, now });
          trxIdx += 1;
          await tx.inventoryTransaction.create({
            data: {
              transactionNumber: `${tr.transferNumber}-REJ-OUT-${trxIdx}`,
              documentId: doc.id,
              documentLineId: docLine.id,
              partId: tr.partId,
              materialLotId: sb.materialLotId,
              physicalCoilId: sb.physicalCoilId,
              productionOperationId: fromOp.id,
              warehouseId: destLoc.warehouseId,
              locationId: destLoc.id,
              transactionType: 'TRANSFER_OUT',
              quantity: take,
              quantitySigned: -take,
              unitId: tr.part.unitId,
              weightKg: takeWeight,
              weightKgSigned: -takeWeight,
              ownership: sb.ownership,
              contractId: sb.contractId,
              contractNumber: sb.contractNumber,
              qualityStatus: 'IN_TRANSIT',
              balanceAfter: inTransitAfter.quantityAfter,
              balanceKgAfter: inTransitAfter.weightAfter,
              transactionDate: now,
              postingStatus: 'POSTED',
              createdByUserId: postingUser.id,
              manufacturingOrderId: mo.id,
            },
          });

          const srcAvailAfter = await adjustStockBalance(tx, {
            partId: tr.partId,
            warehouseId: fromLoc.warehouseId,
            locationId: fromLoc.id,
            materialLotId: sb.materialLotId,
            physicalCoilId: sb.physicalCoilId,
            ownership: sb.ownership,
            contractId: sb.contractId,
            contractNumber: sb.contractNumber,
            qualityStatus: 'AVAILABLE',
            quantity: take,
            weightKg: takeWeight,
            direction: 1,
            now,
          });
          trxIdx += 1;
          await tx.inventoryTransaction.create({
            data: {
              transactionNumber: `${tr.transferNumber}-REJ-IN-${trxIdx}`,
              documentId: doc.id,
              documentLineId: docLine.id,
              partId: tr.partId,
              materialLotId: sb.materialLotId,
              physicalCoilId: sb.physicalCoilId,
              productionOperationId: fromOp.id,
              warehouseId: fromLoc.warehouseId,
              locationId: fromLoc.id,
              transactionType: 'TRANSFER_IN',
              quantity: take,
              quantitySigned: take,
              unitId: tr.part.unitId,
              weightKg: takeWeight,
              weightKgSigned: takeWeight,
              ownership: sb.ownership,
              contractId: sb.contractId,
              contractNumber: sb.contractNumber,
              qualityStatus: 'AVAILABLE',
              balanceAfter: srcAvailAfter.quantityAfter,
              balanceKgAfter: srcAvailAfter.weightAfter,
              transactionDate: now,
              postingStatus: 'POSTED',
              createdByUserId: postingUser.id,
              manufacturingOrderId: mo.id,
            },
          });

          remaining = round6(remaining - take);
        }

        if (remaining > 1e-5) {
          throw new WipServiceError('تخصیص موجودی در راه (IN_TRANSIT) برای رد حواله کامل نشد.', 409, true);
        }

        await tx.productionActivityLog.create({
          data: {
            manufacturingOrderId: mo.id,
            moNumber: mo.moNumber,
            partId: tr.partId,
            productionOperationId: fromOp.id,
            stepNumber: fromOp.stepNumber,
            stepName: fromOp.stepName || fromOp.operation.name,
            activityType: 'TRANSFER_REJECT',
            quantity: qty,
            operatorName: params.rejectedBy || 'بازرس کنترل کیفیت',
            transferId: tr.id,
            timestamp: now,
            notes: `رد و عودت حواله ${tr.transferNumber}: ${params.rejectionReason || ''}`,
          },
        });

        return tx.productionTransfer.findUnique({
          where: { id: tr.id },
          include: {
            manufacturingOrder: { select: { id: true, moNumber: true } },
            part: { select: { id: true, partNumber: true, name: true } },
            fromWarehouse: { select: { id: true, code: true, name: true } },
            toWarehouse: { select: { id: true, code: true, name: true } },
            fromLocation: { select: { id: true, code: true } },
            toLocation: { select: { id: true, code: true } },
          },
        });
      },
      { isolationLevel: 'Serializable', maxWait: 10000, timeout: 30000 },
    );

    await syncWipReadCacheFromPostgres();
    return mapRelationalTransferToDto(transferRow);
  } catch (err) {
    wrapWipTxError(err);
  }
}

async function collectMoTreeDb(tx: any, rootMoIdOrNumber: string, cascadeSubMos: boolean) {
  let root = await tx.manufacturingOrder.findFirst({
    where: { OR: [{ id: rootMoIdOrNumber }, { moNumber: rootMoIdOrNumber }] },
    include: MO_INCLUDE,
  });
  if (!root) {
    const link = await tx.wipManufacturingOrderLink.findUnique({
      where: { wipManufacturingOrderId: rootMoIdOrNumber },
      select: { manufacturingOrderId: true },
    });
    if (link) {
      root = await tx.manufacturingOrder.findUnique({
        where: { id: link.manufacturingOrderId },
        include: MO_INCLUDE,
      });
    }
  }
  if (!root) return null;

  const tree = [root];
  if (cascadeSubMos) {
    const seen = new Set<string>([root.id]);
    const queue = [root.id];
    while (queue.length > 0) {
      const parentId = queue.shift()!;
      const children = await tx.manufacturingOrder.findMany({
        where: { parentMoId: parentId },
        include: MO_INCLUDE,
      });
      for (const child of children) {
        if (!seen.has(child.id)) {
          seen.add(child.id);
          tree.push(child);
          queue.push(child.id);
        }
      }
    }
  }
  return { root, tree };
}

async function analyzeMoRollbackImpactInTx(tx: any, moIdOrNumber: string, cascadeSubMos: boolean) {
  const collected = await collectMoTreeDb(tx, moIdOrNumber, cascadeSubMos);
  if (!collected) return null;

  const { root, tree } = collected;
  const moIds = tree.map((m: any) => m.id);
  const moNumbers = tree.map((m: any) => m.moNumber);
  const opIds = tree.flatMap((m: any) => (m.operations || []).map((o: any) => o.id));

  const linkedDocs = await tx.inventoryDocument.findMany({
    where: {
      isReversed: false,
      documentStatus: { not: 'CANCELLED' },
      postingStatus: { not: 'REVERSED' },
      OR: [
        { referenceNumber: { in: [...moNumbers, ...moIds] } },
        ...(opIds.length > 0 ? [{ lines: { some: { productionOperationId: { in: opIds } } } }] : []),
      ],
    },
    include: {
      warehouse: true,
      lines: { include: { part: true, unit: true, materialLot: true } },
    },
  });

  const linkedDocIds = linkedDocs.map((d: any) => d.id);

  // Gather ALL posted non-reversal InventoryTransactions linked to this MO tree or its documents
  const rawMoTxs = await tx.inventoryTransaction.findMany({
    where: {
      postingStatus: 'POSTED',
      isReversal: false,
      OR: [
        { manufacturingOrderId: { in: moIds } },
        ...(linkedDocIds.length > 0 ? [{ documentId: { in: linkedDocIds } }] : []),
      ],
    },
    include: {
      part: { include: { unit: true } },
      warehouse: true,
      location: true,
      materialLot: true,
    },
    orderBy: [{ transactionDate: 'desc' }, { createdAt: 'desc' }],
  });

  // Deduplicate by ID and exclude any transaction that already has a POSTED reversal row
  const txById = new Map<string, any>();
  for (const t of rawMoTxs) {
    txById.set(t.id, t);
  }
  const candidateTxs = Array.from(txById.values());
  const candidateIds = candidateTxs.map(t => t.id);

  let alreadyReversedIds = new Set<string>();
  if (candidateIds.length > 0) {
    const existingReversals = await tx.inventoryTransaction.findMany({
      where: {
        reversalOfTrxId: { in: candidateIds },
        postingStatus: 'POSTED',
      },
      select: { reversalOfTrxId: true },
    });
    alreadyReversedIds = new Set(
      existingReversals.map((r: any) => r.reversalOfTrxId).filter(Boolean),
    );
  }

  const moTxsToReverse = candidateTxs.filter(t => !alreadyReversedIds.has(t.id));

  const postedIssues = linkedDocs.filter(
    (d: any) => d.postingStatus === 'POSTED' && !['RECEIPT', 'INITIAL_BALANCE', 'RETURN'].includes(d.documentType),
  );
  const postedReceipts = linkedDocs.filter(
    (d: any) => d.postingStatus === 'POSTED' && d.documentType === 'RECEIPT',
  );
  const draftDocs = linkedDocs.filter((d: any) => d.postingStatus !== 'POSTED');

  const materialsToReturn: any[] = [];
  for (const doc of postedIssues) {
    for (const line of doc.lines || []) {
      const qty = num(line.quantity);
      if (qty <= 0) continue;
      materialsToReturn.push({
        documentId: doc.id,
        documentNumber: doc.documentNumber,
        partId: line.partId,
        partCode: line.part.partNumber,
        partName: line.part.name,
        quantity: qty,
        quantityKg: num(line.weightKg),
        unit: line.unit.code,
        warehouseId: doc.warehouseId,
        warehouseName: doc.warehouse.name,
        lotNumber: line.materialLot?.lotNumber,
      });
    }
  }

  // Group net reversal deltas across EVERY exact StockBalance key (catches RECEIPT docs,
  // postWipProductionDb outputs without documentId, WIP transfers, and scrap balances!)
  const netByStockKey = new Map<
    string,
    {
      sample: any;
      netDeltaQty: number;
      netDeltaWeight: number;
    }
  >();

  for (const trx of moTxsToReverse) {
    const signedQty = num(trx.quantitySigned);
    const signedWeight = num(trx.weightKgSigned);
    if (Math.abs(signedQty) <= 1e-9 && Math.abs(signedWeight) <= 1e-9) continue;
    const key = buildStockKey(trx);
    const existing = netByStockKey.get(key);
    if (existing) {
      existing.netDeltaQty = round6(existing.netDeltaQty - signedQty);
      existing.netDeltaWeight = round6(existing.netDeltaWeight - signedWeight);
    } else {
      netByStockKey.set(key, {
        sample: trx,
        netDeltaQty: round6(-signedQty),
        netDeltaWeight: round6(-signedWeight),
      });
    }
  }

  const outputsToDeduct: any[] = [];
  const blockingErrors: string[] = [];

  for (const [, entry] of netByStockKey) {
    const { sample, netDeltaQty, netDeltaWeight } = entry;
    const existingBal = await tx.stockBalance.findFirst({
      where: {
        partId: sample.partId,
        warehouseId: sample.warehouseId,
        locationId: sample.locationId,
        materialLotId: sample.materialLotId,
        physicalCoilId: sample.physicalCoilId,
        ownership: sample.ownership,
        contractId: sample.contractId,
        qualityStatus: sample.qualityStatus,
      },
    });

    const curOnHand = existingBal ? num(existingBal.quantityOnHand) : 0;
    const curAvail = existingBal ? num(existingBal.quantityAvailable) : 0;
    const curWeightOnHand = existingBal ? num(existingBal.weightKgOnHand) : 0;
    const curWeightAvail = existingBal ? num(existingBal.weightKgAvailable) : 0;

    const afterOnHand = round6(curOnHand + netDeltaQty);
    const afterAvail = sample.qualityStatus === 'AVAILABLE' ? round6(curAvail + netDeltaQty) : curAvail;
    const afterWeightOnHand = round6(curWeightOnHand + netDeltaWeight);
    const afterWeightAvail = sample.qualityStatus === 'AVAILABLE' ? round6(curWeightAvail + netDeltaWeight) : curWeightAvail;

    const effectiveAvail = sample.qualityStatus === 'AVAILABLE' ? Math.min(curOnHand, curAvail) : curOnHand;
    const qtyToDeduct = netDeltaQty < -1e-6 ? round6(Math.abs(netDeltaQty)) : 0;
    const qtyShortage = Math.max(0, round6(qtyToDeduct - effectiveAvail));

    const hasNegativeBalance =
      afterOnHand < -1e-5 ||
      afterAvail < -1e-5 ||
      afterWeightOnHand < -1e-5 ||
      afterWeightAvail < -1e-5;

    if (qtyToDeduct > 1e-6 || hasNegativeBalance) {
      const partCode = sample.part?.partNumber || sample.partId;
      const partName = sample.part?.name || partCode;
      const whName = sample.warehouse?.name || sample.warehouseId;
      const locCode = sample.location?.code || sample.locationId || '-';
      outputsToDeduct.push({
        documentId: sample.documentId || null,
        documentNumber: sample.transactionNumber,
        partId: sample.partId,
        partCode,
        partName,
        quantity: qtyToDeduct,
        quantityKg: netDeltaWeight < -1e-6 ? round6(Math.abs(netDeltaWeight)) : 0,
        unit: sample.part?.unit?.code || 'PCS',
        warehouseId: sample.warehouseId,
        warehouseName: whName,
        locationCode: locCode,
        qualityStatus: sample.qualityStatus,
        lotNumber: sample.materialLot?.lotNumber,
        availableAfterIssueReturn: effectiveAvail,
        shortage: qtyShortage,
      });

      if (hasNegativeBalance) {
        blockingErrors.push(
          `خروجی/موجودی «${partName} (${partCode})» در انبار «${whName}» (موقعیت ${locCode}، وضعیت ${sample.qualityStatus}) به مقدار ${qtyToDeduct} پس از تولید مصرف، منتقل یا رزرو شده است (موجودی قابل کسر: ${effectiveAvail}؛ کسری: ${qtyShortage}).`,
        );
      }
    }
  }

  const [transfersCount, logsCount, reservationsCount, txsCount] = await Promise.all([
    tx.productionTransfer.count({ where: { manufacturingOrderId: { in: moIds } } }),
    tx.productionActivityLog.count({ where: { manufacturingOrderId: { in: moIds } } }),
    tx.inventoryReservation.count({ where: { reservedForMOId: { in: moIds } } }),
    tx.inventoryTransaction.count({ where: { manufacturingOrderId: { in: moIds } } }),
  ]);

  return {
    root,
    tree,
    rootMo: mapRelationalMoToWipDto(root),
    treeDtos: tree.map(row => mapRelationalMoToWipDto(row)),
    moIds,
    moNumbers,
    opIds,
    linkedDocs,
    moTxsToReverse,
    postedIssues,
    postedReceipts,
    draftDocs,
    materialsToReturn,
    outputsToDeduct,
    transfersCount,
    logsCount,
    reservationsCount,
    txsCount,
    blockingErrors,
  };
}

export async function analyzeMoRollbackImpactDb(moIdOrNumber: string, cascadeSubMos = true) {
  const prisma = getWipPrisma();
  const impact = await analyzeMoRollbackImpactInTx(prisma, moIdOrNumber, cascadeSubMos);
  if (!impact) return null;

  return {
    rootMo: impact.rootMo,
    tree: impact.treeDtos,
    moIds: impact.moIds,
    moNumbers: impact.moNumbers,
    opIds: impact.opIds,
    postedIssues: impact.postedIssues,
    postedReceipts: impact.postedReceipts,
    draftDocs: impact.draftDocs,
    materialsToReturn: impact.materialsToReturn,
    outputsToDeduct: impact.outputsToDeduct,
    transfersCount: impact.transfersCount,
    logsCount: impact.logsCount,
    reservationsCount: impact.reservationsCount,
    txsCount: impact.txsCount,
    blockingErrors: impact.blockingErrors,
    canRollback: impact.blockingErrors.length === 0,
  };
}

export async function deleteManufacturingOrderWithRollbackDb(params: {
  moIdOrNumber: string;
  cascadeSubMos: boolean;
  reason: string;
  requestedUserId?: string;
}) {
  const prisma = getWipPrisma();
  try {
    const summary = await prisma.$transaction(
      async (tx: any) => {
        // Re-evaluate full rollback impact atomically inside the Serializable tx (closes TOCTOU races)
        const impact = await analyzeMoRollbackImpactInTx(tx, params.moIdOrNumber, params.cascadeSubMos);
        if (!impact) {
          throw new WipServiceError('دستور تولید مورد نظر جهت حذف یافت نشد.', 404);
        }
        if (impact.blockingErrors.length > 0) {
          throw new WipServiceError(
            `امکان حذف و بازگشت دستور تولید وجود ندارد: ${impact.blockingErrors.join(' | ')}`,
            409,
            true,
          );
        }

        const { root, moIds, moNumbers, opIds, linkedDocs, moTxsToReverse, outputsToDeduct } = impact;
        const now = new Date();
        const postingUser = await resolvePostingUser(tx, params.requestedUserId);

        // Apply positive reversal deltas (+delta) BEFORE negative reversal deltas (-delta) so that
        // intermediate StockBalance steps never dip below zero when reversing paired movements.
        const orderedReversals = [...moTxsToReverse].sort((a: any, b: any) => {
          const da = -num(a.quantitySigned);
          const db = -num(b.quantitySigned);
          if (da > 0 && db <= 0) return -1;
          if (da <= 0 && db > 0) return 1;
          return 0;
        });

        for (const trx of orderedReversals) {
          const signedQty = num(trx.quantitySigned);
          const signedWeight = num(trx.weightKgSigned);
          if (Math.abs(signedQty) <= 1e-9 && Math.abs(signedWeight) <= 1e-9) continue;

          const existingBal = await tx.stockBalance.findFirst({
            where: {
              partId: trx.partId,
              warehouseId: trx.warehouseId,
              locationId: trx.locationId,
              materialLotId: trx.materialLotId,
              physicalCoilId: trx.physicalCoilId,
              ownership: trx.ownership,
              contractId: trx.contractId,
              qualityStatus: trx.qualityStatus,
            },
          });

          const deltaQty = round6(-signedQty);
          const deltaWeight = round6(-signedWeight);
          let balanceAfter = 0;
          let balanceKgAfter = 0;

          if (existingBal) {
            const rawOnHand = round6(num(existingBal.quantityOnHand) + deltaQty);
            const rawAvail =
              trx.qualityStatus === 'AVAILABLE'
                ? round6(num(existingBal.quantityAvailable) + deltaQty)
                : num(existingBal.quantityAvailable);
            const rawWeightOnHand = round6(num(existingBal.weightKgOnHand) + deltaWeight);
            const rawWeightAvail =
              trx.qualityStatus === 'AVAILABLE'
                ? round6(num(existingBal.weightKgAvailable) + deltaWeight)
                : num(existingBal.weightKgAvailable);

            // Fail closed — NEVER clamp real negative stock discrepancies to zero
            if (
              rawOnHand < -1e-5 ||
              rawAvail < -1e-5 ||
              rawWeightOnHand < -1e-5 ||
              rawWeightAvail < -1e-5
            ) {
              throw new WipServiceError(
                `عدم تطابق مانده انبار هنگام ابطال تراکنش ${trx.transactionNumber}: مانده پس از ابطال منفی می‌شود (مقدار=${rawOnHand}، آزاد=${rawAvail}، وزن=${rawWeightOnHand}).`,
                409,
                true,
              );
            }

            const nextOnHand = rawOnHand < 0 ? 0 : rawOnHand;
            const nextAvail = rawAvail < 0 ? 0 : rawAvail;
            const nextW = rawWeightOnHand < 0 ? 0 : rawWeightOnHand;
            const nextWAvail = rawWeightAvail < 0 ? 0 : rawWeightAvail;

            await tx.stockBalance.update({
              where: { id: existingBal.id },
              data: {
                quantityOnHand: nextOnHand,
                quantityAvailable: nextAvail,
                weightKgOnHand: nextW,
                weightKgAvailable: nextWAvail,
                lastTransactionAt: now,
              },
            });
            balanceAfter = nextOnHand;
            balanceKgAfter = nextW;
          } else {
            if (deltaQty < -1e-5 || deltaWeight < -1e-5) {
              throw new WipServiceError(
                `ردیف مانده موجودی برای کسر جبرانی تراکنش ${trx.transactionNumber} یافت نشد؛ عملیات ابطال لغو شد.`,
                409,
                true,
              );
            }
            const safeQty = deltaQty < 0 ? 0 : deltaQty;
            const safeWeight = deltaWeight < 0 ? 0 : deltaWeight;
            await tx.stockBalance.create({
              data: {
                partId: trx.partId,
                warehouseId: trx.warehouseId,
                locationId: trx.locationId,
                materialLotId: trx.materialLotId,
                physicalCoilId: trx.physicalCoilId,
                ownership: trx.ownership,
                contractId: trx.contractId,
                contractNumber: trx.contractNumber,
                qualityStatus: trx.qualityStatus,
                quantityOnHand: safeQty,
                quantityReserved: 0,
                quantityAvailable: trx.qualityStatus === 'AVAILABLE' ? safeQty : 0,
                weightKgOnHand: safeWeight,
                weightKgReserved: 0,
                weightKgAvailable: trx.qualityStatus === 'AVAILABLE' ? safeWeight : 0,
                lastTransactionAt: now,
              },
            });
            balanceAfter = safeQty;
            balanceKgAfter = safeWeight;
          }

          // Create offsetting POSTED reversal entry while keeping original entry POSTED
          // so SUM(quantitySigned WHERE postingStatus = 'POSTED') === StockBalance is conserved!
          await tx.inventoryTransaction.create({
            data: {
              transactionNumber: `REV-${trx.transactionNumber}-${randomUUID().slice(0, 4).toUpperCase()}`,
              documentId: trx.documentId,
              partId: trx.partId,
              materialLotId: trx.materialLotId,
              physicalCoilId: trx.physicalCoilId,
              warehouseId: trx.warehouseId,
              locationId: trx.locationId,
              transactionType: deltaQty >= 0 ? 'ADJUSTMENT_POS' : 'ADJUSTMENT_NEG',
              quantity: Math.abs(deltaQty),
              quantitySigned: deltaQty,
              unitId: trx.unitId,
              weightKg: Math.abs(deltaWeight),
              weightKgSigned: deltaWeight,
              ownership: trx.ownership,
              contractId: trx.contractId,
              contractNumber: trx.contractNumber,
              qualityStatus: trx.qualityStatus,
              balanceAfter,
              balanceKgAfter,
              transactionDate: now,
              postingStatus: 'POSTED',
              isReversal: true,
              reversalOfTrxId: trx.id,
              createdByUserId: postingUser.id,
            },
          });

          // Detach FK links before deleting MO/op/report, but KEEP postingStatus = 'POSTED'
          await tx.inventoryTransaction.update({
            where: { id: trx.id },
            data: {
              manufacturingOrderId: null,
              productionOperationId: null,
              productionReportId: null,
            },
          });
        }

        // Restore PhysicalCoil & MaterialLot weights for BOTH CoilIssueReturnRecord issues
        // AND performBackedMaterialLoadInTx raw-material issues (zero double-restoration)
        const coilRecords = await tx.coilIssueReturnRecord.findMany({
          where: { manufacturingOrderId: { in: moIds } },
        });
        const coilRecordDocIds = new Set<string>();
        const restoreKgByCoilId = new Map<string, number>();
        const restoreKgByLotId = new Map<string, number>();

        for (const rec of coilRecords) {
          if (rec.inventoryDocumentId) coilRecordDocIds.add(rec.inventoryDocumentId);
          const netIssuedKg = round6(Math.max(0, num(rec.issuedWeightKg) - num(rec.returnedWeightKg)));
          if (netIssuedKg > 1e-9 && rec.coilId) {
            restoreKgByCoilId.set(rec.coilId, round6((restoreKgByCoilId.get(rec.coilId) || 0) + netIssuedKg));
            const coilRow = await tx.physicalCoil.findUnique({
              where: { id: rec.coilId },
              select: { materialLotId: true },
            });
            if (coilRow?.materialLotId) {
              restoreKgByLotId.set(
                coilRow.materialLotId,
                round6((restoreKgByLotId.get(coilRow.materialLotId) || 0) + netIssuedKg),
              );
            }
          }
        }

        for (const trx of moTxsToReverse) {
          if (
            trx.transactionType === 'OUTBOUND' &&
            trx.productionReportId == null &&
            num(trx.weightKgSigned) < -1e-9 &&
            (!trx.documentId || !coilRecordDocIds.has(trx.documentId))
          ) {
            const restoreKg = round6(Math.abs(num(trx.weightKgSigned)));
            if (trx.physicalCoilId) {
              restoreKgByCoilId.set(
                trx.physicalCoilId,
                round6((restoreKgByCoilId.get(trx.physicalCoilId) || 0) + restoreKg),
              );
            }
            if (trx.materialLotId) {
              restoreKgByLotId.set(
                trx.materialLotId,
                round6((restoreKgByLotId.get(trx.materialLotId) || 0) + restoreKg),
              );
            }
          }
        }

        for (const [coilId, restoreKg] of restoreKgByCoilId) {
          if (restoreKg <= 1e-9) continue;
          const coil = await tx.physicalCoil.findUnique({ where: { id: coilId } });
          if (!coil) continue;
          const origWeight = num(coil.originalWeightKg);
          const nextRemaining = round6(num(coil.remainingWeightKg) + restoreKg);
          if (origWeight > 0 && nextRemaining > origWeight + 1e-4) {
            throw new WipServiceError(
              `بازگشت وزن کلاف ${coil.coilId} (${nextRemaining} kg) از وزن اولیه (${origWeight} kg) بیشتر می‌شود؛ ابطال لغو شد.`,
              409,
              true,
            );
          }
          const safeRemaining = origWeight > 0 ? Math.min(origWeight, nextRemaining) : nextRemaining;
          const nextStatus =
            origWeight > 0 && safeRemaining < origWeight - 1e-4 ? 'PARTIALLY_ISSUED' : 'AVAILABLE';
          await tx.physicalCoil.update({
            where: { id: coil.id },
            data: {
              remainingWeightKg: safeRemaining,
              physicalStatus: nextStatus,
            },
          });
        }

        for (const [lotId, restoreKg] of restoreKgByLotId) {
          if (restoreKg <= 1e-9) continue;
          const lot = await tx.materialLot.findUnique({ where: { id: lotId } });
          if (!lot) continue;
          const initWeight = num(lot.initialWeightKg);
          const nextRemaining = round6(num(lot.remainingWeightKg) + restoreKg);
          if (initWeight > 0 && nextRemaining > initWeight + 1e-4) {
            throw new WipServiceError(
              `بازگشت وزن لات ${lot.lotNumber} (${nextRemaining} kg) از وزن اولیه (${initWeight} kg) بیشتر می‌شود؛ ابطال لغو شد.`,
              409,
              true,
            );
          }
          const safeRemaining = initWeight > 0 ? Math.min(initWeight, nextRemaining) : nextRemaining;
          await tx.materialLot.update({
            where: { id: lot.id },
            data: {
              remainingWeightKg: safeRemaining,
              status: 'AVAILABLE',
            },
          });
        }

        await tx.coilIssueReturnRecord.deleteMany({ where: { manufacturingOrderId: { in: moIds } } });

        const reversalDocumentNumbers: string[] = [];
        let draftsCancelled = 0;
        for (const doc of linkedDocs) {
          if (doc.postingStatus === 'POSTED') {
            await tx.inventoryDocument.update({
              where: { id: doc.id },
              data: {
                isReversed: true,
                postingStatus: 'REVERSED',
                notes: `${doc.notes ? doc.notes + ' | ' : ''}ابطال بابت حذف ${root.moNumber}: ${params.reason}`,
              },
            });
            reversalDocumentNumbers.push(doc.documentNumber);
          } else {
            await tx.inventoryDocument.update({
              where: { id: doc.id },
              data: {
                documentStatus: 'CANCELLED',
                notes: `${doc.notes ? doc.notes + ' | ' : ''}لغو بابت حذف ${root.moNumber}: ${params.reason}`,
              },
            });
            draftsCancelled += 1;
          }
        }

        for (const mId of moIds) {
          await releaseMoReservationsInTx(tx, mId, {
            reason: params.reason,
            now,
            prismaUserId: postingUser.id,
          });
        }
        const reservationsRes = await tx.inventoryReservation.deleteMany({ where: { reservedForMOId: { in: moIds } } });
        await tx.inventoryDocumentLine.updateMany({
          where: { productionOperationId: { in: opIds } },
          data: { productionOperationId: null },
        });
        await tx.productionScrap.deleteMany({ where: { productionOperationId: { in: opIds } } });
        await tx.machineAssignment.deleteMany({ where: { productionOperationId: { in: opIds } } });
        await tx.productionReport.deleteMany({ where: { manufacturingOrderId: { in: moIds } } });
        const transfersRes = await tx.productionTransfer.deleteMany({ where: { manufacturingOrderId: { in: moIds } } });
        const logsRes = await tx.productionActivityLog.deleteMany({ where: { manufacturingOrderId: { in: moIds } } });

        if (opIds.length > 0) {
          await tx.wipOperationLink.deleteMany({ where: { productionOperationId: { in: opIds } } });
        }
        await tx.wipManufacturingOrderLink.deleteMany({ where: { manufacturingOrderId: { in: moIds } } });
        await tx.productionOperation.deleteMany({ where: { manufacturingOrderId: { in: moIds } } });
        await tx.manufacturingOrder.deleteMany({ where: { id: { in: moIds } } });

        await tx.auditLog.create({
          data: {
            userId: postingUser.id,
            action: 'CASCADE_DELETE_MO_ROLLBACK',
            entityName: 'ManufacturingOrder',
            entityId: root.id,
            newValues: {
              deletedMoNumbers: moNumbers,
              reason: params.reason,
              reversalDocumentNumbers,
              restoredCoils: Array.from(restoreKgByCoilId.entries()),
              restoredLots: Array.from(restoreKgByLotId.entries()),
            },
          },
        });

        return {
          rootMoNumber: root.moNumber,
          deletedMoNumbers: moNumbers,
          deletedMoCount: moIds.length,
          deletedTransfersCount: transfersRes.count,
          deletedLogsCount: logsRes.count,
          reversalDocumentsCount: reversalDocumentNumbers.length,
          reversalDocumentNumbers,
          draftsCancelled,
          reservationsRemoved: reservationsRes.count,
          transactionsRemoved: moTxsToReverse.length,
          materialsReturnedCount: impact.materialsToReturn.length,
          outputsDeductedCount: outputsToDeduct.length,
        };
      },
      { isolationLevel: 'Serializable', maxWait: 10000, timeout: 30000 },
    );

    await syncWipReadCacheFromPostgres();
    return summary;
  } catch (err) {
    wrapWipTxError(err);
  }
}

export async function repairMisplacedAssemblyWipBalancesDb() {
  const prisma = getWipPrisma();
  const result = await prisma.$transaction(async (tx: any) => {
    const asyLoc = await resolveLocationByCodeOrId(tx, 'LOC-ASY-IN');
    const finLocs = await tx.warehouseLocation.findMany({
      where: {
        OR: [{ code: 'LOC-FIN-P1' }, { warehouse: { type: 'FINISHED_GOODS' } }],
      },
      select: { id: true, warehouseId: true, code: true },
    });
    const finLocIds = finLocs.map((l: any) => l.id);
    const finWarehouseIds = Array.from(new Set(finLocs.map((l: any) => l.warehouseId)));

    // 1. Re-point any ASSEMBLY ProductionOperations off Finished Goods -> WH-WIP-WELD / LOC-ASY-IN
    const assemblyOps = await tx.productionOperation.findMany({
      where: {
        operation: { processType: 'ASSEMBLY' },
        OR: [
          { warehouseLocationCode: 'LOC-FIN-P1' },
          ...(finLocIds.length > 0 ? [{ locationId: { in: finLocIds } }] : []),
        ],
      },
      select: { id: true },
    });
    let updatedOperationsCount = 0;
    if (assemblyOps.length > 0) {
      const upd = await tx.productionOperation.updateMany({
        where: { id: { in: assemblyOps.map((o: any) => o.id) } },
        data: {
          warehouseId: asyLoc.warehouseId,
          locationId: asyLoc.id,
          warehouseLocationCode: asyLoc.code,
        },
      });
      updatedOperationsCount = upd.count;
    }

    // 2. Relocate any RAW_MATERIAL / CONSUMABLE StockBalances accidentally staged in FINISHED_GOODS warehouse
    let relocatedBalancesCount = 0;
    const relocatedParts: Array<{ partCode: string; quantity: number }> = [];
    if (finWarehouseIds.length > 0) {
      const misplacedBalances = await tx.stockBalance.findMany({
        where: {
          warehouseId: { in: finWarehouseIds },
          part: { category: { in: ['RAW_MATERIAL', 'CONSUMABLE'] } },
        },
        include: { part: { select: { partNumber: true } } },
      });

      for (const bal of misplacedBalances) {
        const existingTarget = await tx.stockBalance.findFirst({
          where: {
            partId: bal.partId,
            warehouseId: asyLoc.warehouseId,
            locationId: asyLoc.id,
            materialLotId: bal.materialLotId ?? null,
            physicalCoilId: bal.physicalCoilId ?? null,
            ownership: bal.ownership,
            contractId: bal.contractId ?? null,
            qualityStatus: bal.qualityStatus,
          },
        });

        if (existingTarget && existingTarget.id !== bal.id) {
          await tx.stockBalance.update({
            where: { id: existingTarget.id },
            data: {
              quantityOnHand: num(existingTarget.quantityOnHand) + num(bal.quantityOnHand),
              quantityReserved: num(existingTarget.quantityReserved) + num(bal.quantityReserved),
              quantityAvailable: num(existingTarget.quantityAvailable) + num(bal.quantityAvailable),
              weightKgOnHand: num(existingTarget.weightKgOnHand) + num(bal.weightKgOnHand),
              weightKgReserved: num(existingTarget.weightKgReserved) + num(bal.weightKgReserved),
              weightKgAvailable: num(existingTarget.weightKgAvailable) + num(bal.weightKgAvailable),
            },
          });
          await tx.stockBalance.delete({ where: { id: bal.id } });
        } else {
          await tx.stockBalance.update({
            where: { id: bal.id },
            data: {
              warehouseId: asyLoc.warehouseId,
              locationId: asyLoc.id,
            },
          });
        }
        relocatedBalancesCount++;
        relocatedParts.push({ partCode: bal.part?.partNumber || bal.partId, quantity: num(bal.quantityOnHand) });
      }

      // 3. Align ISSUE document lines & ledger entries for RAW_MATERIAL / CONSUMABLE sent to FINISHED_GOODS
      if (finLocIds.length > 0 || finWarehouseIds.length > 0) {
        const badLines = await tx.inventoryDocumentLine.findMany({
          where: {
            part: { category: { in: ['RAW_MATERIAL', 'CONSUMABLE'] } },
            document: { documentType: 'ISSUE' },
            OR: [
              ...(finLocIds.length > 0 ? [{ targetLocationId: { in: finLocIds } }] : []),
              ...(finWarehouseIds.length > 0 ? [{ document: { targetWarehouseId: { in: finWarehouseIds } } }] : []),
            ],
          },
          select: { id: true, documentId: true },
        });
        if (badLines.length > 0) {
          const lineIds = badLines.map((l: any) => l.id);
          const docIds = Array.from(new Set(badLines.map((l: any) => l.documentId)));
          await tx.inventoryDocumentLine.updateMany({
            where: { id: { in: lineIds } },
            data: { targetLocationId: asyLoc.id },
          });
          await tx.inventoryDocument.updateMany({
            where: { id: { in: docIds }, targetWarehouseId: { in: finWarehouseIds } },
            data: { targetWarehouseId: asyLoc.warehouseId },
          });
          await tx.inventoryTransaction.updateMany({
            where: {
              documentId: { in: docIds },
              warehouseId: { in: finWarehouseIds },
              part: { category: { in: ['RAW_MATERIAL', 'CONSUMABLE'] } },
            },
            data: {
              warehouseId: asyLoc.warehouseId,
              locationId: asyLoc.id,
            },
          });
        }
      }
    }

    return {
      updatedOperationsCount,
      relocatedBalancesCount,
      relocatedParts,
      targetWarehouseCode: asyLoc.warehouse?.code || 'WH-WIP-WELD',
      targetLocationCode: asyLoc.code,
    };
  });

  await syncWipReadCacheFromPostgres();
  return result;
}

/**
 * Inspects a Manufacturing Order and a specific operation to explain why stage balance is 0,
 * verifying linkage between Production Plans -> MOs -> OP staging stock balances -> 261 issues.
 */
export async function getWipStageBalanceDiagnosticsDb(params: {
  moId: string;
  operationId?: string;
}) {
  const prisma = getWipPrisma();
  const rawMoId = String(params.moId || '').trim();
  if (!rawMoId) {
    throw new WipServiceError('شناسه دستور تولید برای بررسی عیب‌یابی الزامی است.', 400);
  }

  let mo = await prisma.manufacturingOrder.findFirst({
    where: { OR: [{ id: rawMoId }, { moNumber: rawMoId }] },
    include: {
      ...MO_INCLUDE,
      plan: { select: { id: true, planNumber: true, title: true, status: true } },
      planLine: { select: { id: true, plannedQty: true, partId: true } },
    },
  });
  if (!mo) {
    const link = await prisma.wipManufacturingOrderLink.findUnique({
      where: { wipManufacturingOrderId: rawMoId },
      select: { manufacturingOrderId: true },
    });
    if (link) {
      mo = await prisma.manufacturingOrder.findUnique({
        where: { id: link.manufacturingOrderId },
        include: {
          ...MO_INCLUDE,
          plan: { select: { id: true, planNumber: true, title: true, status: true } },
          planLine: { select: { id: true, plannedQty: true, partId: true } },
        },
      });
    }
  }
  if (!mo) {
    throw new WipServiceError('دستور تولید مورد نظر در پایگاه داده یافت نشد.', 404);
  }

  const opsSorted = [...(mo.operations || [])].sort(
    (a: any, b: any) => (a.sequence ?? a.stepNumber) - (b.sequence ?? b.stepNumber) || a.stepNumber - b.stepNumber,
  );
  let resolvedOperationId = params.operationId;
  if (resolvedOperationId && typeof prisma.wipOperationLink?.findUnique === 'function') {
    const directMatch = opsSorted.some(
      (o: any) => o.id === resolvedOperationId || o.stepCode === resolvedOperationId,
    );
    if (!directMatch) {
      const opLink = await prisma.wipOperationLink.findUnique({
        where: { wipOperationId: resolvedOperationId },
        select: { productionOperationId: true },
      });
      if (opLink?.productionOperationId) {
        resolvedOperationId = opLink.productionOperationId;
      }
    }
  }
  const targetOp = resolvedOperationId
    ? opsSorted.find((o: any) => o.id === resolvedOperationId || o.stepCode === resolvedOperationId)
    : opsSorted[0];
  if (!targetOp) {
    throw new WipServiceError('عملیات هدف در مسیر تولید این دستور ساخت یافت نشد.', 404);
  }

  const opIndex = opsSorted.findIndex((o: any) => o.id === targetOp.id);
  const isFirstOp = opIndex === 0;
  const prevOp = opIndex > 0 ? opsSorted[opIndex - 1] : null;
  const waitingInputQty = num(targetOp.waitingInputQty);
  const inProgressQty = num(targetOp.inProgressQty);
  const availableStationQty = round6(waitingInputQty + inProgressQty);

  const stagingLoc = await resolveOperationStagingLocationInTx(prisma, targetOp);
  const moScopedBalances = stagingLoc
    ? await resolveMoScopedBalancesInTx(prisma, {
        moId: mo.id,
        partId: mo.partId,
        warehouseId: stagingLoc.warehouseId,
        locationId: stagingLoc.id,
        qualityStatus: 'AVAILABLE',
      })
    : [];
  const ledgerStagingQty = round6(moScopedBalances.reduce((sum, b) => sum + num(b.allowedQty), 0));

  const recovery = isFirstOp
    ? await computeRecoverableOp1StageQtyInTx(prisma, mo, targetOp)
    : {
        recoverableQty: 0,
        issuedDocsCount: 0,
        issuedDocumentNumbers: [],
        coilIssuesCount: 0,
        totalIssuedWeightKg: 0,
        sourceOwnership: 'COMPANY_OWNED',
        sourceContractId: null,
        sourceContractNumber: null,
        sourceMaterialLotId: null,
        sourcePhysicalCoilId: null,
        primaryDocumentId: null,
        derivationMethod: 'NON_OP1',
      };

  let rootCauseCode = 'HEALTHY';
  let rootCauseMessageFa = 'موجودی پای ایستگاه آماده ثبت گزارش تولید است.';

  if (availableStationQty <= 0) {
    if (isFirstOp && recovery.recoverableQty > 0) {
      rootCauseCode = 'ISSUED_261_NOT_STAGED_TO_OP1';
      if (recovery.issuedDocsCount > 0) {
        rootCauseMessageFa = `تعداد ${recovery.issuedDocsCount.toLocaleString('fa-IR')} سند حواله ۲۶۱ (${recovery.issuedDocumentNumbers.join('، ') || 'مواد اولیه'}) برای این دستور ساخت ثبت شده اما به موجودی مرحله اول (OP-1) متصل نشده بود. ${recovery.recoverableQty.toLocaleString('fa-IR')} عدد قابل همگام‌سازی خودکار است.`;
      } else {
        rootCauseMessageFa = `تعداد ${recovery.coilIssuesCount.toLocaleString('fa-IR')} رکورد حواله کلاف ساپکو (۲۶۱) به وزن ${recovery.totalIssuedWeightKg.toLocaleString('fa-IR')} کیلوگرم برای این دستور ساخت ثبت شده اما به موجودی مرحله اول (OP-1) متصل نشده بود. ${recovery.recoverableQty.toLocaleString('fa-IR')} عدد قابل همگام‌سازی خودکار است.`;
      }
    } else if (isFirstOp && (recovery.issuedDocsCount > 0 || recovery.coilIssuesCount > 0)) {
      rootCauseCode = 'OP1_CONSUMED_OR_WEIGHT_UNMAPPED';
      rootCauseMessageFa = 'حواله ۲۶۱ برای این دستور ثبت شده اما کل موجودی قبلاً مصرف شده یا وزن ناخالص قطعه برای تبدیل کیلوگرم به تعداد تعریف نشده است.';
    } else if (isFirstOp) {
      rootCauseCode = 'NO_261_MATERIAL_ISSUE_FOR_MO';
      rootCauseMessageFa = 'هنوز هیچ سند حواله ۲۶۱ (بارگذاری ورق/مواد اولیه) با شماره ارجاع این دستور تولید ثبت و نهایی نشده است.';
    } else if (prevOp && num(prevOp.outputGoodQty) <= 0) {
      rootCauseCode = 'UPSTREAM_OP_NO_OUTPUT';
      rootCauseMessageFa = `مرحله قبلی (${prevOp.stepCode || `OP-${prevOp.stepNumber}`}) هنوز خروجی سالم ثبت نکرده است.`;
    } else {
      rootCauseCode = 'PENDING_TRANSFER_OR_CONSUMED';
      rootCauseMessageFa = 'موجودی مرحله قبل هنوز به این ایستگاه تحویل (Transfer) نشده یا تمام موجودی این ایستگاه قبلاً گزارش شده است.';
    }
  } else if (ledgerStagingQty + 1e-6 < availableStationQty) {
    rootCauseCode = 'LEDGER_STAGING_MISMATCH';
    rootCauseMessageFa = `موجودی کاردکس ایستگاه (${ledgerStagingQty}) کمتر از موجودی صف عملیات (${availableStationQty}) است.`;
  }

  logWipStageDiagnostic(availableStationQty <= 0 ? 'WARN' : 'INFO', 'STAGE_BALANCE_DIAGNOSTIC_CHECK', {
    moId: mo.id,
    moNumber: mo.moNumber,
    operationId: targetOp.id,
    stepNumber: targetOp.stepNumber,
    details: {
      rootCauseCode,
      availableStationQty,
      ledgerStagingQty,
      recoverableQty: recovery.recoverableQty,
      issuedDocsCount: recovery.issuedDocsCount,
      planLinked: Boolean(mo.planId),
    },
  });

  return {
    moId: mo.id,
    moNumber: mo.moNumber,
    moStatus: mo.status,
    targetQty: num(mo.targetQty),
    initialInputQty: num(mo.initialInputQty),
    partId: mo.partId,
    partCode: mo.part?.partNumber || '',
    partName: mo.part?.name || '',
    planLink: {
      linked: Boolean(mo.planId),
      planId: mo.planId || null,
      planCode: mo.plan?.planNumber || null,
      planTitle: mo.plan?.title || null,
      planLineId: mo.planLineId || null,
      planLinePlannedQty: mo.planLine ? num(mo.planLine.plannedQty) : null,
    },
    operation: {
      id: targetOp.id,
      stepNumber: targetOp.stepNumber,
      stepCode: targetOp.stepCode,
      stepName: targetOp.stepName || targetOp.operation?.name || '',
      isFirstOp,
      status: targetOp.status,
      plannedQty: num(targetOp.plannedQty),
      waitingInputQty,
      inProgressQty,
      availableStationQty,
      outputGoodQty: num(targetOp.outputGoodQty),
      outputScrapQty: num(targetOp.outputScrapQty),
    },
    stagingLocation: stagingLoc
      ? {
          warehouseId: stagingLoc.warehouseId,
          locationId: stagingLoc.id,
          locationCode: stagingLoc.code,
          ledgerStagingQty,
        }
      : null,
    upstreamOperation: prevOp
      ? {
          id: prevOp.id,
          stepNumber: prevOp.stepNumber,
          stepCode: prevOp.stepCode,
          outputGoodQty: num(prevOp.outputGoodQty),
          status: prevOp.status,
        }
      : null,
    materialIssues: {
      issuedDocsCount: recovery.issuedDocsCount,
      issuedDocumentNumbers: recovery.issuedDocumentNumbers,
      coilIssuesCount: recovery.coilIssuesCount,
      totalIssuedWeightKg: recovery.totalIssuedWeightKg,
      recoverableQty: recovery.recoverableQty,
      derivationMethod: recovery.derivationMethod,
    },
    rootCauseCode,
    rootCauseMessageFa,
    canAutoReconcile: isFirstOp && recovery.recoverableQty > 0,
    recentLogs: getRecentWipStageDiagnosticLogs({ moId: mo.id, limit: 15 }),
  };
}

/**
 * Reconciles OP-1 waitingInputQty & staging StockBalance from already-posted 261 material issues.
 */
export async function reconcileZeroStageBalanceFromIssuedMaterialsDb(params: {
  moId: string;
  operationId?: string;
  requestedUserId?: string;
}) {
  const prisma = getWipPrisma();
  const rawMoId = String(params.moId || '').trim();
  if (!rawMoId) {
    throw new WipServiceError('شناسه دستور تولید الزامی است.', 400);
  }

  const outcome = await prisma.$transaction(
    async (tx: any) => {
      let mo = await tx.manufacturingOrder.findFirst({
        where: { OR: [{ id: rawMoId }, { moNumber: rawMoId }] },
        include: MO_INCLUDE,
      });
      if (!mo) {
        const link = await tx.wipManufacturingOrderLink.findUnique({
          where: { wipManufacturingOrderId: rawMoId },
          select: { manufacturingOrderId: true },
        });
        if (link) {
          mo = await tx.manufacturingOrder.findUnique({
            where: { id: link.manufacturingOrderId },
            include: MO_INCLUDE,
          });
        }
      }
      if (!mo) throw new WipServiceError('دستور تولید یافت نشد.', 404);
      assertMoMutable(mo);

      const opsSorted = [...(mo.operations || [])].sort(
        (a: any, b: any) => (a.sequence ?? a.stepNumber) - (b.sequence ?? b.stepNumber) || a.stepNumber - b.stepNumber,
      );
      const firstOp = opsSorted[0];
      if (!firstOp) throw new WipServiceError('عملیات اول در مسیر تولید تعریف نشده است.', 400);

      let resolvedOperationId = params.operationId;
      if (resolvedOperationId && resolvedOperationId !== firstOp.id && resolvedOperationId !== firstOp.stepCode && typeof tx.wipOperationLink?.findUnique === 'function') {
        const opLink = await tx.wipOperationLink.findUnique({
          where: { wipOperationId: resolvedOperationId },
          select: { productionOperationId: true },
        });
        if (opLink?.productionOperationId) {
          resolvedOperationId = opLink.productionOperationId;
        }
      }

      if (resolvedOperationId && resolvedOperationId !== firstOp.id && resolvedOperationId !== firstOp.stepCode) {
        throw new WipServiceError('همگام‌سازی از حواله ۲۶۱ فقط برای مرحله اول (OP-1) مجاز است.', 400);
      }

      const recovery = await computeRecoverableOp1StageQtyInTx(tx, mo, firstOp);
      if (recovery.recoverableQty <= 0) {
        throw new WipServiceError(
          'حواله ۲۶۱ همگام‌سازی‌نشده‌ای برای مرحله اول این دستور ساخت یافت نشد. ابتدا حواله مصرف ۲۶۱ را ثبت کنید.',
          409,
        );
      }

      const applied = await applyOp1StageBalanceRecoveryInTx(tx, {
        mo,
        firstOp,
        recoverableQty: recovery.recoverableQty,
        totalIssuedWeightKg: recovery.totalIssuedWeightKg,
        sourceOwnership: recovery.sourceOwnership,
        sourceContractId: recovery.sourceContractId,
        sourceContractNumber: recovery.sourceContractNumber,
        sourceMaterialLotId: recovery.sourceMaterialLotId,
        sourcePhysicalCoilId: recovery.sourcePhysicalCoilId,
        primaryDocumentId: recovery.primaryDocumentId,
        derivationMethod: recovery.derivationMethod,
        requestedUserId: params.requestedUserId,
        reason: 'MANUAL_DIAGNOSTIC_RECONCILE',
      });

      const updatedMo = await tx.manufacturingOrder.findUnique({
        where: { id: mo.id },
        include: MO_INCLUDE,
      });

      return {
        reconciledQty: applied?.reconciledQty || 0,
        stagingLocationCode: applied?.stagingLocationCode || '',
        derivationMethod: applied?.derivationMethod || recovery.derivationMethod,
        issuedDocumentNumbers: recovery.issuedDocumentNumbers,
        mo: mapRelationalMoToWipDto(updatedMo),
      };
    },
    { isolationLevel: 'Serializable', maxWait: 10000, timeout: 30000 },
  );

  await syncWipReadCacheFromPostgres();
  return outcome;
}

const DB_WEIGHT_SNAPSHOT_REGEX = /\s*\[WT_SNAP:([0-9]+(?:\.[0-9]+)?)\]/i;

function applyDbWeightSnapshotTag(notes: string | null | undefined, weightKg: number, overwrite = false): string {
  const safeWeight = Math.round(Number(weightKg) * 1000000) / 1000000;
  if (!Number.isFinite(safeWeight) || safeWeight <= 0) return String(notes || '');
  const current = String(notes || '');
  if (DB_WEIGHT_SNAPSHOT_REGEX.test(current)) {
    if (!overwrite) return current;
    return current.replace(DB_WEIGHT_SNAPSHOT_REGEX, ` [WT_SNAP:${safeWeight}]`).trim();
  }
  return `${current}${current.trim() ? ' ' : ''}[WT_SNAP:${safeWeight}]`.trim();
}

/**
 * Freezes the previous unit weight onto all historical ProductionReport & ProductionActivityLog
 * records of a part that do not yet carry a [WT_SNAP:...] tag, so updating Part.weightNetKg
 * never silently corrupts historical production weights.
 */
export async function freezeHistoricalReportWeightsDb(params: {
  partId?: string;
  partCode?: string;
  previousUnitWeightKg: number;
  excludeMoId?: string;
  tx?: any;
}): Promise<{ frozenReportsCount: number; frozenLogsCount: number }> {
  const prevWt = Number(params.previousUnitWeightKg);
  if (!Number.isFinite(prevWt) || prevWt <= 0) {
    return { frozenReportsCount: 0, frozenLogsCount: 0 };
  }

  const db = params.tx || getWipPrisma();
  const part = await db.part.findFirst({
    where: {
      OR: [
        ...(params.partId ? [{ id: params.partId }] : []),
        ...(params.partCode ? [{ partNumber: params.partCode }] : []),
      ],
    },
    select: { id: true },
  });
  if (!part) return { frozenReportsCount: 0, frozenLogsCount: 0 };

  const moWhere: any = { partId: part.id };
  if (params.excludeMoId) {
    moWhere.id = { not: params.excludeMoId };
  }
  const mos = await db.manufacturingOrder.findMany({
    where: moWhere,
    select: { id: true },
  });
  const moIds = mos.map((m: any) => m.id);
  if (moIds.length === 0) return { frozenReportsCount: 0, frozenLogsCount: 0 };

  const [reports, logs] = await Promise.all([
    db.productionReport.findMany({
      where: { manufacturingOrderId: { in: moIds } },
      select: { id: true, notes: true },
    }),
    db.productionActivityLog
      .findMany({
        where: {
          manufacturingOrderId: { in: moIds },
          activityType: { in: ['PRODUCTION_REPORT', 'PRODUCTION_RUN', 'OPERATION_PRODUCTION'] },
        },
        select: { id: true, notes: true },
      })
      .catch(() => []),
  ]);

  let frozenReportsCount = 0;
  for (const r of reports) {
    if (!DB_WEIGHT_SNAPSHOT_REGEX.test(String(r.notes || ''))) {
      await db.productionReport.update({
        where: { id: r.id },
        data: { notes: applyDbWeightSnapshotTag(r.notes, prevWt, false) },
      });
      frozenReportsCount += 1;
    }
  }

  let frozenLogsCount = 0;
  for (const l of logs as any[]) {
    if (!DB_WEIGHT_SNAPSHOT_REGEX.test(String(l.notes || ''))) {
      await db.productionActivityLog.update({
        where: { id: l.id },
        data: { notes: applyDbWeightSnapshotTag(l.notes, prevWt, false) },
      });
      frozenLogsCount += 1;
    }
  }

  return { frozenReportsCount, frozenLogsCount };
}

/**
 * Standard ERP Engineering Change / Target Revision for a Manufacturing Order:
 * - Updates ManufacturingOrder.targetQty & all ProductionOperation.plannedQty
 * - Automatically re-opens COMPLETED operations / MO if goodOutput < newTargetQty
 * - Preserves historical inventory documents and past reports by freezing previous unit weights
 * - Optionally syncs linked MPS ProductionPlanLine.plannedQty
 * - Optionally updates Part.weightNetKg for future orders (after freezing historical weights)
 * - Strictly opt-in recalculation of THIS MO's historical report weights if explicitly requested
 */
export async function reviseManufacturingOrderDb(params: {
  moIdOrNumber: string;
  newTargetQuantity: number;
  oldUnitWeightKg?: number;
  newUnitWeightKg?: number;
  updatePartMasterWeight?: boolean;
  syncLinkedMpsPlanLine?: boolean;
  preserveHistoricalReports?: boolean;
  recalculateMoHistoricalWeights?: boolean;
  reason: string;
  requestedUserId?: string;
  actorName?: string;
}) {
  const prisma = getWipPrisma();
  const rawMoId = String(params.moIdOrNumber || '').trim();
  if (!rawMoId) {
    throw new WipServiceError('شناسه دستور تولید الزامی است.', 400);
  }

  const nextTarget = Math.round(Number(params.newTargetQuantity));
  if (!Number.isFinite(nextTarget) || nextTarget <= 0) {
    throw new WipServiceError('تیراژ هدف جدید باید یک عدد صحیح و بزرگ‌تر از صفر باشد.', 400);
  }

  const outcome = await prisma.$transaction(
    async (tx: any) => {
      let mo = await tx.manufacturingOrder.findFirst({
        where: { OR: [{ id: rawMoId }, { moNumber: rawMoId }] },
        include: {
          ...MO_INCLUDE,
          planLine: true,
        },
      });
      if (!mo) {
        const link = await tx.wipManufacturingOrderLink.findUnique({
          where: { wipManufacturingOrderId: rawMoId },
          select: { manufacturingOrderId: true },
        });
        if (link) {
          mo = await tx.manufacturingOrder.findUnique({
            where: { id: link.manufacturingOrderId },
            include: {
              ...MO_INCLUDE,
              planLine: true,
            },
          });
        }
      }

      if (!mo) {
        throw new WipServiceError('دستور تولید مورد نظر یافت نشد.', 404);
      }
      if (mo.status === 'CANCELLED' || mo.status === 'CLOSED') {
        throw new WipServiceError('امکان اصلاح تیراژ برای دستور تولید لغوشده یا بسته‌شده وجود ندارد.', 409);
      }

      const completedQty = num(mo.completedQty);
      if (nextTarget < completedQty) {
        throw new WipServiceError(
          `تیراژ هدف جدید (${nextTarget}) نمی‌تواند کمتر از تعداد سالم تکمیل‌شده قبلی (${completedQty}) باشد.`,
          400,
        );
      }

      const now = new Date();
      const postingUser = await resolvePostingUser(tx, params.requestedUserId);
      const previousTargetQuantity = Math.round(num(mo.targetQty));
      const targetDelta = nextTarget - previousTargetQuantity;

      const currentPartWeight = num(mo.part?.weightNetKg);
      const oldWt =
        Number.isFinite(Number(params.oldUnitWeightKg)) && Number(params.oldUnitWeightKg) > 0
          ? Number(params.oldUnitWeightKg)
          : currentPartWeight;
      const newWt =
        Number.isFinite(Number(params.newUnitWeightKg)) && Number(params.newUnitWeightKg) > 0
          ? Number(params.newUnitWeightKg)
          : 0;
      const weightChanged = newWt > 0 && oldWt > 0 && Math.abs(oldWt - newWt) > 1e-6;

      // 1. Freeze historical reports BEFORE any Part master weight change so past documents stay intact
      let frozenOtherReportsCount = 0;
      let frozenOtherLogsCount = 0;
      if (params.updatePartMasterWeight && weightChanged && mo.partId) {
        const frozen = await freezeHistoricalReportWeightsDb({
          partId: mo.partId,
          previousUnitWeightKg: oldWt,
          excludeMoId: params.recalculateMoHistoricalWeights ? mo.id : undefined,
          tx,
        });
        frozenOtherReportsCount = frozen.frozenReportsCount;
        frozenOtherLogsCount = frozen.frozenLogsCount;

        const oldGross = num(mo.part?.weightGrossKg);
        const nextGross = oldGross > 0 && oldWt > 0 ? round6(oldGross * (newWt / oldWt)) : newWt;
        await tx.part.update({
          where: { id: mo.partId },
          data: {
            weightNetKg: newWt,
            weightGrossKg: nextGross,
          },
        });
      }

      // 2. Handle THIS MO's existing reports: freeze at oldWt by default, or recalculate with newWt ONLY if opted-in
      let updatedMoReportsCount = 0;
      if (weightChanged || (params.recalculateMoHistoricalWeights && newWt > 0)) {
        const [moReports, moLogs] = await Promise.all([
          tx.productionReport.findMany({
            where: { manufacturingOrderId: mo.id },
            select: { id: true, notes: true },
          }),
          tx.productionActivityLog
            .findMany({
              where: {
                manufacturingOrderId: mo.id,
                activityType: { in: ['PRODUCTION_REPORT', 'PRODUCTION_RUN', 'OPERATION_PRODUCTION'] },
              },
              select: { id: true, notes: true },
            })
            .catch(() => []),
        ]);

        if (params.recalculateMoHistoricalWeights && newWt > 0) {
          for (const r of moReports) {
            await tx.productionReport.update({
              where: { id: r.id },
              data: { notes: applyDbWeightSnapshotTag(r.notes, newWt, true) },
            });
            updatedMoReportsCount += 1;
          }
          for (const l of moLogs as any[]) {
            await tx.productionActivityLog.update({
              where: { id: l.id },
              data: { notes: applyDbWeightSnapshotTag(l.notes, newWt, true) },
            });
          }
        } else if (params.preserveHistoricalReports !== false && oldWt > 0) {
          for (const r of moReports) {
            if (!DB_WEIGHT_SNAPSHOT_REGEX.test(String(r.notes || ''))) {
              await tx.productionReport.update({
                where: { id: r.id },
                data: { notes: applyDbWeightSnapshotTag(r.notes, oldWt, false) },
              });
              updatedMoReportsCount += 1;
            }
          }
          for (const l of moLogs as any[]) {
            if (!DB_WEIGHT_SNAPSHOT_REGEX.test(String(l.notes || ''))) {
              await tx.productionActivityLog.update({
                where: { id: l.id },
                data: { notes: applyDbWeightSnapshotTag(l.notes, oldWt, false) },
              });
            }
          }
        }
      }

      // 3. Update operations plannedQty and auto-reopen any operation that fell below new target
      let reopenedOperationsCount = 0;
      const sortedOps = [...(mo.operations || [])].sort(
        (a: any, b: any) => (a.sequence ?? a.stepNumber) - (b.sequence ?? b.stepNumber) || a.stepNumber - b.stepNumber,
      );
      const firstOp = sortedOps[0] || null;
      let ecnYieldCreditedQty = 0;

      // If part unit weight was reduced (newWt < oldWt) and target increased on an MO that already
      // received raw material, the already-issued steel yields extra pieces directly into OP-1 & its cardex.
      if (targetDelta > 0 && weightChanged && newWt < oldWt && firstOp) {
        const baseLoadedQty = Math.max(
          num(mo.initialInputQty),
          round6(num(firstOp.inputQty) + num(firstOp.waitingInputQty) + num(firstOp.inProgressQty)),
        );
        if (baseLoadedQty > 0) {
          let issuedWeightYieldExtra = 0;
          if (typeof tx.coilIssueReturnRecord?.findMany === 'function') {
            const moCoilIssues = await tx.coilIssueReturnRecord
              .findMany({ where: { manufacturingOrderId: mo.id, issuedWeightKg: { gt: 0 } } })
              .catch(() => []);
            const totalCoilKg = (moCoilIssues || []).reduce((s: number, r: any) => s + num(r.issuedWeightKg), 0);
            if (totalCoilKg > 0 && newWt > 0) {
              issuedWeightYieldExtra = Math.max(0, Math.floor((totalCoilKg + 1e-6) / newWt) - baseLoadedQty);
            }
          }
          const ratioYieldExtra = Math.max(0, Math.round(baseLoadedQty * (oldWt / newWt) - baseLoadedQty));
          ecnYieldCreditedQty = Math.min(targetDelta, Math.max(ratioYieldExtra, issuedWeightYieldExtra));
        }
      }

      for (const op of sortedOps) {
        const isFirst = firstOp && op.id === firstOp.id;
        const creditHere = isFirst && ecnYieldCreditedQty > 0 ? ecnYieldCreditedQty : 0;
        const opGood = num(op.outputGoodQty);
        const shouldReopen = (op.status === 'COMPLETED' && opGood < nextTarget) || (creditHere > 0 && op.status === 'COMPLETED');
        const nextOpStatus = shouldReopen
          ? opGood > 0 || num(op.inProgressQty) > 0 || num(op.waitingInputQty) + creditHere > 0
            ? 'IN_PROGRESS'
            : 'PENDING'
          : creditHere > 0 && op.status === 'PENDING'
          ? 'READY'
          : op.status;

        await tx.productionOperation.update({
          where: { id: op.id },
          data: {
            plannedQty: nextTarget,
            ...(creditHere > 0 ? { waitingInputQty: { increment: creditHere }, lastActivityAt: now } : {}),
            ...(shouldReopen || (creditHere > 0 && op.status === 'PENDING')
              ? { status: nextOpStatus, ...(shouldReopen ? { endDate: null } : {}), lastActivityAt: now }
              : {}),
            version: { increment: 1 },
          },
        });
        if (shouldReopen) reopenedOperationsCount += 1;
      }

      if (ecnYieldCreditedQty > 0 && firstOp && mo.part) {
        const firstStageLoc = await resolveOperationStagingLocationInTx(tx, firstOp);
        if (firstStageLoc) {
          const effectiveUnitWt = newWt > 0 ? newWt : num(mo.part.weightNetKg);
          const creditWeightKg = round6(ecnYieldCreditedQty * (effectiveUnitWt > 0 ? effectiveUnitWt : 0));
          const existingFirstBalances = await resolveMoScopedBalancesInTx(tx, {
            moId: mo.id,
            partId: mo.partId,
            warehouseId: firstStageLoc.warehouseId,
            locationId: firstStageLoc.id,
            qualityStatus: 'AVAILABLE',
          });
          const primaryBal = existingFirstBalances[0]?.balance || null;
          const stageAfter = await adjustStockBalance(tx, {
            partId: mo.partId,
            warehouseId: firstStageLoc.warehouseId,
            locationId: firstStageLoc.id,
            materialLotId: primaryBal?.materialLotId || null,
            physicalCoilId: primaryBal?.physicalCoilId || null,
            ownership: primaryBal?.ownership || 'COMPANY_OWNED',
            contractId: primaryBal?.contractId || null,
            contractNumber: primaryBal?.contractNumber || null,
            qualityStatus: 'AVAILABLE',
            quantity: ecnYieldCreditedQty,
            weightKg: creditWeightKg,
            direction: 1,
            now,
          });
          await tx.inventoryTransaction.create({
            data: {
              transactionNumber: `TRX-WIP-ECN-YIELD-${mo.moNumber}-OP${firstOp.stepNumber}-${randomUUID().slice(0, 6).toUpperCase()}`,
              partId: mo.partId,
              materialLotId: primaryBal?.materialLotId || null,
              physicalCoilId: primaryBal?.physicalCoilId || null,
              productionOperationId: firstOp.id,
              warehouseId: firstStageLoc.warehouseId,
              locationId: firstStageLoc.id,
              transactionType: 'INBOUND',
              quantity: ecnYieldCreditedQty,
              quantitySigned: ecnYieldCreditedQty,
              unitId: mo.part.unitId,
              weightKg: creditWeightKg,
              weightKgSigned: creditWeightKg,
              ownership: primaryBal?.ownership || 'COMPANY_OWNED',
              contractId: primaryBal?.contractId || null,
              contractNumber: primaryBal?.contractNumber || null,
              qualityStatus: 'AVAILABLE',
              balanceAfter: stageAfter.quantityAfter,
              balanceKgAfter: stageAfter.weightAfter,
              transactionDate: now,
              postingStatus: 'POSTED',
              createdByUserId: postingUser.id,
              manufacturingOrderId: mo.id,
            },
          });
        }
      }

      // 4. Update MO targetQty, reopen if COMPLETED and now < nextTarget, append ECN audit note
      const reopenedMo = mo.status === 'COMPLETED' && completedQty < nextTarget;
      const wtNote = weightChanged ? ` | اصلاح وزن: ${oldWt} ← ${newWt} kg` : '';
      const yieldNote = ecnYieldCreditedQty > 0 ? ` | شارژ راندمان ایستگاه اول: +${ecnYieldCreditedQty} عدد` : '';
      const revisionLine = `[ECN ${now.toISOString().slice(0, 10)}] اصلاح تیراژ هدف: ${previousTargetQuantity} ← ${nextTarget} عدد${wtNote}${yieldNote} | دلیل: ${params.reason}${params.actorName ? ` (${params.actorName})` : ''}`;
      const nextNotes = mo.notes ? `${mo.notes}\n${revisionLine}` : revisionLine;

      await tx.manufacturingOrder.update({
        where: { id: mo.id },
        data: {
          targetQty: nextTarget,
          ...(ecnYieldCreditedQty > 0 ? { initialInputQty: { increment: ecnYieldCreditedQty } } : {}),
          notes: nextNotes,
          ...(reopenedMo ? { status: 'IN_PROGRESS', actualEndDate: null, closedAt: null } : {}),
          version: { increment: 1 },
        },
      });

      // 5. Optionally sync linked MPS ProductionPlanLine.plannedQty so plan-vs-actual reports match
      let syncedPlanLineId: string | null = null;
      let previousPlanLineQty: number | null = null;
      let newPlanLineQty: number | null = null;
      if (params.syncLinkedMpsPlanLine && mo.planLineId && mo.planLine) {
        previousPlanLineQty = Math.round(num(mo.planLine.plannedQty));
        newPlanLineQty = Math.max(nextTarget, previousPlanLineQty + targetDelta);
        const reopenPlanLine = mo.planLine.status === 'COMPLETED' && num(mo.planLine.producedQty) < newPlanLineQty;
        await tx.productionPlanLine.update({
          where: { id: mo.planLineId },
          data: {
            plannedQty: newPlanLineQty,
            ...(reopenPlanLine ? { status: 'IN_PROGRESS' } : {}),
          },
        });
        syncedPlanLineId = mo.planLineId;
      }

      // 6. Write immutable ERP AuditLog entry
      if (typeof tx.auditLog?.create === 'function') {
        await tx.auditLog
          .create({
            data: {
              userId: postingUser?.id || null,
              action: 'REVISE_MO_TARGET_ECN',
              entityName: 'ManufacturingOrder',
              entityId: mo.id,
              oldValues: {
                moNumber: mo.moNumber,
                partCode: mo.part?.partNumber || null,
                partName: mo.part?.name || null,
                targetQty: previousTargetQuantity,
                unitWeightKg: oldWt || null,
                planLineQty: previousPlanLineQty,
              },
              newValues: {
                moNumber: mo.moNumber,
                partCode: mo.part?.partNumber || null,
                partName: mo.part?.name || null,
                targetQty: nextTarget,
                unitWeightKg: newWt || null,
                updatePartMasterWeight: Boolean(params.updatePartMasterWeight),
                syncLinkedMpsPlanLine: Boolean(syncedPlanLineId),
                planLineQty: newPlanLineQty,
                preserveHistoricalReports: params.preserveHistoricalReports !== false,
                recalculateMoHistoricalWeights: Boolean(params.recalculateMoHistoricalWeights),
                reason: params.reason,
                auditNote: revisionLine,
              },
            },
          })
          .catch(() => {});
      }

      const updatedMo = await tx.manufacturingOrder.findUnique({
        where: { id: mo.id },
        include: MO_INCLUDE,
      });

      return {
        mo: mapRelationalMoToWipDto(updatedMo),
        previousTargetQuantity,
        newTargetQuantity: nextTarget,
        reopenedOperationsCount,
        reopenedMo,
        updatedPartMasterWeight: Boolean(params.updatePartMasterWeight && weightChanged),
        syncedPlanLineId,
        previousPlanLineQty,
        newPlanLineQty,
        frozenOtherReportsCount,
        frozenOtherLogsCount,
        updatedMoReportsCount,
      };
    },
    { isolationLevel: 'Serializable', maxWait: 10000, timeout: 30000 },
  );

  await syncWipReadCacheFromPostgres();
  return outcome;
}



