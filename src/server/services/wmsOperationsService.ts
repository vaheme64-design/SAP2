import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { getPrismaClient } from '../db/prisma';
import {
  PICKING_TIER_LABELS_FA,
  type BinTransferResultDto,
  type PickingSuggestionItemDto,
  type PickingSuggestionsResponseDto,
  type WarehouseBinUtilizationDto,
} from '../../types/wmsOperations';

export class WmsOperationError extends Error {
  readonly code: string;
  readonly statusCode: number;

  constructor(code: string, statusCode: number, message: string) {
    super(message);
    this.name = 'WmsOperationError';
    this.code = code;
    this.statusCode = statusCode;
  }
}

let testPrismaOverride: any = null;

export function __setWmsPrismaForTests(client: any | null): void {
  testPrismaOverride = client;
}

function getDb(): any {
  return testPrismaOverride || getPrismaClient();
}

const EPS = 1e-6;
const MICRO = 1_000_000n;
const THICKNESS_TOLERANCE_MM = 0.05;

const toNumber = (val: unknown): number => {
  const n = Number(val ?? 0);
  return Number.isFinite(n) ? n : 0;
};

const round6 = (val: number): number => {
  const scaled = Math.round(val * 1_000_000);
  return Number(BigInt(scaled)) / Number(MICRO);
};

const round3 = (val: number): number => Math.round(val * 1000) / 1000;

export const BinTransferSchema = z.object({
  sourceLocationId: z.string().trim().min(1, 'انتخاب موقعیت مبدأ الزامی است.'),
  targetLocationId: z.string().trim().min(1, 'انتخاب موقعیت مقصد الزامی است.'),
  partId: z.string().trim().min(1, 'انتخاب کالا / قطعه الزامی است.'),
  quantity: z.number().positive('مقدار جابجایی باید بزرگ‌تر از صفر باشد.'),
  weightKg: z.number().positive('وزن جابجایی باید بزرگ‌تر از صفر باشد.').optional(),
  physicalCoilId: z.string().trim().optional().nullable(),
  materialLotId: z.string().trim().optional().nullable(),
  ownership: z.string().trim().optional().default('COMPANY_OWNED'),
  contractId: z.string().trim().optional().nullable(),
  qualityStatus: z.string().trim().optional().default('AVAILABLE'),
  actorName: z.string().trim().min(1).max(120).optional().default('انباردار'),
  actorUserId: z.string().trim().optional(),
  notes: z.string().trim().max(500).optional(),
  idempotencyKey: z.string().trim().min(6).max(140).optional(),
});

export type BinTransferInput = z.input<typeof BinTransferSchema>;

export const SuggestPickingSchema = z.object({
  partId: z.string().trim().optional(),
  materialGrade: z.string().trim().optional(),
  thicknessMm: z.number().positive().optional(),
  requiredWidthMm: z.number().positive().optional(),
  requiredWeightKg: z.number().positive('وزن مورد نیاز باید بزرگ‌تر از صفر باشد.'),
  warehouseId: z.string().trim().optional(),
});

export type SuggestPickingInput = z.input<typeof SuggestPickingSchema>;

async function allocateBinDocNumberInTx(tx: any, now: Date): Promise<string> {
  const year = now.getFullYear();
  const code = `BIN-${year}`;
  if (typeof tx.documentSequence?.upsert === 'function') {
    const seq = await tx.documentSequence.upsert({
      where: { code },
      update: { currentValue: { increment: 1 } },
      create: {
        code,
        prefix: 'BIN',
        year,
        currentValue: 1,
        step: 1,
        padding: 4,
      },
    });
    const pad = Number(seq?.padding ?? 4);
    const val = Number(seq?.currentValue ?? 1);
    return `BIN-${year}-${String(val).padStart(pad, '0')}`;
  }
  return `BIN-${year}-${randomUUID().slice(0, 6).toUpperCase()}`;
}

async function resolveActorUserId(tx: any, requestedUserId?: string): Promise<string> {
  if (requestedUserId) {
    const found = await tx.user.findUnique({ where: { id: requestedUserId }, select: { id: true } });
    if (found?.id) return found.id;
  }
  const fallback = await tx.user.findFirst({ orderBy: { id: 'asc' }, select: { id: true } });
  if (!fallback?.id) {
    throw new WmsOperationError('USER_REQUIRED', 422, 'حداقل یک کاربر ثبت‌شده برای صدور سند انبار لازم است.');
  }
  return fallback.id;
}

/**
 * Lists active warehouse bins along with live occupied weight and maxCapacityKg headroom.
 */
export async function listWarehouseBinsWithUtilization(
  warehouseId?: string,
): Promise<WarehouseBinUtilizationDto[]> {
  const prisma = getDb();
  const locations = await prisma.warehouseLocation.findMany({
    where: {
      active: true,
      ...(warehouseId ? { warehouseId } : {}),
    },
    include: { warehouse: true },
    orderBy: [{ warehouseId: 'asc' }, { code: 'asc' }],
  });

  const locIds = (locations || []).map((l: any) => l.id);
  const weightByLoc = new Map<string, number>();

  if (locIds.length > 0 && typeof prisma.stockBalance?.findMany === 'function') {
    const balances = await prisma.stockBalance.findMany({
      where: { locationId: { in: locIds } },
      select: { locationId: true, weightKgOnHand: true },
    });
    for (const b of balances || []) {
      if (!b.locationId) continue;
      weightByLoc.set(
        b.locationId,
        round6((weightByLoc.get(b.locationId) || 0) + toNumber(b.weightKgOnHand)),
      );
    }
  }

  return (locations || []).map((loc: any) => {
    const currentWeightKg = round3(weightByLoc.get(loc.id) || 0);
    const maxCap = loc.maxCapacityKg != null ? round3(toNumber(loc.maxCapacityKg)) : null;
    const availableCapacityKg =
      maxCap !== null && maxCap > 0 ? round3(Math.max(0, maxCap - currentWeightKg)) : null;
    const utilizationPercent =
      maxCap !== null && maxCap > 0
        ? round3(Math.min(999, (currentWeightKg / maxCap) * 100))
        : null;

    return {
      id: loc.id,
      warehouseId: loc.warehouseId,
      warehouseCode: loc.warehouse?.code || '',
      warehouseName: loc.warehouse?.name || '',
      code: loc.code,
      aisle: loc.aisle || null,
      rack: loc.rack || null,
      shelf: loc.shelf || null,
      bin: loc.bin || null,
      maxCapacityKg: maxCap,
      currentWeightKg,
      availableCapacityKg,
      utilizationPercent,
      active: Boolean(loc.active),
    };
  });
}

/**
 * Atomic internal Bin-to-Bin Transfer (`BIN_TRANSFER`) within a single warehouse.
 * Enforces target `WarehouseLocation.maxCapacityKg`, optimistic concurrency,
 * immutable `InventoryDocument` + paired `InventoryTransaction` (`TRANSFER_OUT`/`TRANSFER_IN`),
 * and moves `PhysicalCoil.warehouseLocationId` when a coil is specified.
 */
export async function executeBinToBinTransfer(
  rawInput: BinTransferInput,
): Promise<BinTransferResultDto> {
  const parsed = BinTransferSchema.safeParse(rawInput);
  if (!parsed.success) {
    throw new WmsOperationError(
      'BIN_TRANSFER_VALIDATION_ERROR',
      422,
      parsed.error.issues[0]?.message || 'اطلاعات جابجایی داخلی نامعتبر است.',
    );
  }
  const input = parsed.data;
  if (input.sourceLocationId === input.targetLocationId) {
    throw new WmsOperationError(
      'BIN_TRANSFER_SAME_LOCATION',
      400,
      'موقعیت مبدأ و مقصد جابجایی داخلی نمی‌تواند یکسان باشد.',
    );
  }

  const prisma = getDb();
  const now = new Date();

  const runInTx = async (tx: any): Promise<BinTransferResultDto> => {
    if (input.idempotencyKey && typeof tx.inventoryDocument?.findUnique === 'function') {
      const existingDoc = await tx.inventoryDocument.findUnique({
        where: { idempotencyKey: input.idempotencyKey },
        include: { warehouse: true, lines: { include: { part: true, location: true, targetLocation: true } } },
      });
      if (existingDoc) {
        const line = existingDoc.lines?.[0];
        return {
          documentId: existingDoc.id,
          documentNumber: existingDoc.documentNumber,
          idempotentReplay: true,
          warehouseId: existingDoc.warehouseId,
          warehouseName: existingDoc.warehouse?.name || '',
          sourceLocationId: line?.locationId || input.sourceLocationId,
          sourceLocationCode: line?.location?.code || '',
          targetLocationId: line?.targetLocationId || input.targetLocationId,
          targetLocationCode: line?.targetLocation?.code || '',
          partId: line?.partId || input.partId,
          partCode: line?.part?.partNumber || '',
          partName: line?.part?.name || '',
          quantity: toNumber(line?.quantity ?? input.quantity),
          weightKg: toNumber(line?.weightKg ?? input.weightKg ?? input.quantity),
          physicalCoilId: line?.physicalCoilId || null,
          targetWeightAfterKg: 0,
          targetMaxCapacityKg: line?.targetLocation?.maxCapacityKg != null ? toNumber(line.targetLocation.maxCapacityKg) : null,
          transferredAt: (existingDoc.postedAt || existingDoc.createdAt || now).toISOString(),
        };
      }
    }

    const [sourceLoc, targetLoc, part] = await Promise.all([
      tx.warehouseLocation.findUnique({ where: { id: input.sourceLocationId }, include: { warehouse: true } }),
      tx.warehouseLocation.findUnique({ where: { id: input.targetLocationId }, include: { warehouse: true } }),
      tx.part.findUnique({ where: { id: input.partId }, include: { unit: true } }),
    ]);

    if (!sourceLoc || !sourceLoc.active) {
      throw new WmsOperationError('SOURCE_LOCATION_NOT_FOUND', 404, 'موقعیت مبدأ فعال یافت نشد.');
    }
    if (!targetLoc || !targetLoc.active) {
      throw new WmsOperationError('TARGET_LOCATION_NOT_FOUND', 404, 'موقعیت مقصد فعال یافت نشد.');
    }
    if (sourceLoc.warehouseId !== targetLoc.warehouseId) {
      throw new WmsOperationError(
        'BIN_TRANSFER_CROSS_WAREHOUSE',
        400,
        'جابجایی داخلی (BIN_TRANSFER) فقط بین لوکیشن‌های یک انبار واحد مجاز است.',
      );
    }
    if (!part) {
      throw new WmsOperationError('PART_NOT_FOUND', 404, 'کالای مورد نظر یافت نشد.');
    }

    const moveQty = round6(input.quantity);
    const unitCode = String(part.unit?.code || '').toUpperCase();
    const inferredWeight =
      input.weightKg != null
        ? round6(input.weightKg)
        : unitCode === 'KG'
          ? moveQty
          : unitCode === 'TON' || unitCode === 'T'
            ? round6(moveQty * 1000)
            : round6(moveQty * (toNumber(part.weightNetKg) || toNumber(part.weightGrossKg) || 1));

    // Check target location capacity constraint BEFORE mutating balances
    const targetMaxCap = targetLoc.maxCapacityKg != null ? toNumber(targetLoc.maxCapacityKg) : null;
    const existingTargetBalances = await tx.stockBalance.findMany({
      where: { locationId: targetLoc.id },
      select: { weightKgOnHand: true },
    });
    const currentTargetWeightKg = round6(
      (existingTargetBalances || []).reduce((sum: number, row: any) => sum + toNumber(row.weightKgOnHand), 0),
    );
    const projectedTargetWeightKg = round6(currentTargetWeightKg + inferredWeight);
    if (targetMaxCap !== null && targetMaxCap > 0 && projectedTargetWeightKg > targetMaxCap + EPS) {
      throw new WmsOperationError(
        'LOCATION_CAPACITY_EXCEEDED',
        409,
        `ظرفیت لوکیشن مقصد «${targetLoc.code}» (${targetMaxCap} کیلوگرم) تکمیل است. موجودی فعلی ${currentTargetWeightKg} + وزن انتقالی ${inferredWeight} = ${projectedTargetWeightKg} کیلوگرم.`,
      );
    }

    // Locate source StockBalance and guard against overdraft / negative stock
    const sourceBalances = await tx.stockBalance.findMany({
      where: {
        partId: part.id,
        warehouseId: sourceLoc.warehouseId,
        locationId: sourceLoc.id,
        ...(input.physicalCoilId ? { physicalCoilId: input.physicalCoilId } : {}),
        ...(input.materialLotId ? { materialLotId: input.materialLotId } : {}),
        qualityStatus: input.qualityStatus,
      },
    });
    const sourceBal = (sourceBalances || []).find(
      (b: any) =>
        toNumber(b.quantityAvailable) + EPS >= moveQty &&
        toNumber(b.weightKgAvailable) + EPS >= inferredWeight,
    );
    if (!sourceBal) {
      const totalAvail = round6(
        (sourceBalances || []).reduce((s: number, b: any) => s + toNumber(b.quantityAvailable), 0),
      );
      throw new WmsOperationError(
        'INSUFFICIENT_SOURCE_BIN_STOCK',
        409,
        `موجودی قابل برداشت در لوکیشن مبدأ «${sourceLoc.code}» (${totalAvail}) کمتر از مقدار درخواستی (${moveQty}) است.`,
      );
    }

    const srcNextQty = round6(toNumber(sourceBal.quantityOnHand) - moveQty);
    const srcNextAvail = round6(toNumber(sourceBal.quantityAvailable) - moveQty);
    const srcNextWt = round6(Math.max(0, toNumber(sourceBal.weightKgOnHand) - inferredWeight));
    const srcNextWtAvail = round6(Math.max(0, toNumber(sourceBal.weightKgAvailable) - inferredWeight));

    const srcCas = await tx.stockBalance.updateMany({
      where: {
        id: sourceBal.id,
        ...(sourceBal.version != null ? { version: sourceBal.version } : {}),
        quantityAvailable: { gte: Math.max(0, moveQty - EPS) },
      },
      data: {
        quantityOnHand: srcNextQty,
        quantityAvailable: srcNextAvail,
        weightKgOnHand: srcNextWt,
        weightKgAvailable: srcNextWtAvail,
        lastTransactionAt: now,
        version: { increment: 1 },
      },
    });
    if (srcCas.count !== 1) {
      throw new WmsOperationError(
        'SOURCE_BIN_CONCURRENCY_CONFLICT',
        409,
        'موجودی لوکیشن مبدأ هم‌زمان تغییر کرده است؛ لطفاً مجدداً تلاش کنید.',
      );
    }

    // Upsert target StockBalance matching ownership/contract/lot/coil/quality
    const targetCandidates = await tx.stockBalance.findMany({
      where: {
        partId: part.id,
        warehouseId: targetLoc.warehouseId,
        locationId: targetLoc.id,
        materialLotId: sourceBal.materialLotId ?? null,
        physicalCoilId: sourceBal.physicalCoilId ?? null,
        ownership: sourceBal.ownership || input.ownership,
        contractId: sourceBal.contractId ?? null,
        qualityStatus: sourceBal.qualityStatus || input.qualityStatus,
      },
    });
    let targetBal = targetCandidates?.[0] || null;
    let tgtNextQty = moveQty;
    let tgtNextWt = inferredWeight;

    if (targetBal) {
      tgtNextQty = round6(toNumber(targetBal.quantityOnHand) + moveQty);
      tgtNextWt = round6(toNumber(targetBal.weightKgOnHand) + inferredWeight);
      await tx.stockBalance.update({
        where: { id: targetBal.id },
        data: {
          quantityOnHand: tgtNextQty,
          quantityAvailable: round6(toNumber(targetBal.quantityAvailable) + moveQty),
          weightKgOnHand: tgtNextWt,
          weightKgAvailable: round6(toNumber(targetBal.weightKgAvailable) + inferredWeight),
          lastTransactionAt: now,
          version: { increment: 1 },
        },
      });
    } else {
      targetBal = await tx.stockBalance.create({
        data: {
          partId: part.id,
          warehouseId: targetLoc.warehouseId,
          locationId: targetLoc.id,
          materialLotId: sourceBal.materialLotId ?? null,
          physicalCoilId: sourceBal.physicalCoilId ?? null,
          ownership: sourceBal.ownership || input.ownership,
          contractId: sourceBal.contractId ?? null,
          contractNumber: sourceBal.contractNumber ?? null,
          qualityStatus: sourceBal.qualityStatus || input.qualityStatus,
          quantityOnHand: moveQty,
          quantityReserved: 0,
          quantityAvailable: moveQty,
          weightKgOnHand: inferredWeight,
          weightKgReserved: 0,
          weightKgAvailable: inferredWeight,
          lastTransactionAt: now,
          version: 1,
        },
      });
    }

    // Update physical coil location pointer if moving a coil balance
    if (input.physicalCoilId && typeof tx.physicalCoil?.update === 'function') {
      const coil = await tx.physicalCoil.findUnique({ where: { id: input.physicalCoilId } });
      if (coil && coil.warehouseId === targetLoc.warehouseId) {
        await tx.physicalCoil.update({
          where: { id: coil.id },
          data: {
            warehouseLocationId: targetLoc.id,
            version: { increment: 1 },
          },
        });
      }
    }

    const userId = await resolveActorUserId(tx, input.actorUserId);
    const documentNumber = await allocateBinDocNumberInTx(tx, now);

    const doc = await tx.inventoryDocument.create({
      data: {
        documentNumber,
        documentType: 'BIN_TRANSFER',
        documentDate: now,
        documentStatus: 'CONFIRMED',
        postingStatus: 'POSTED',
        warehouseId: sourceLoc.warehouseId,
        targetWarehouseId: targetLoc.warehouseId,
        referenceType: input.physicalCoilId ? 'SAPCO_COIL' : 'MANUAL',
        referenceNumber: `${sourceLoc.code} -> ${targetLoc.code}`,
        createdByUserId: userId,
        postedByUserId: userId,
        postedAt: now,
        idempotencyKey: input.idempotencyKey || null,
        notes: input.notes || `جابجایی داخلی از ${sourceLoc.code} به ${targetLoc.code} توسط ${input.actorName}`,
        lines: {
          create: [
            {
              lineNumber: 1,
              partId: part.id,
              materialLotId: sourceBal.materialLotId ?? null,
              physicalCoilId: sourceBal.physicalCoilId ?? null,
              locationId: sourceLoc.id,
              targetLocationId: targetLoc.id,
              quantity: moveQty,
              unitId: part.unitId,
              weightKg: inferredWeight,
              ownership: sourceBal.ownership || input.ownership,
              contractId: sourceBal.contractId ?? null,
              contractNumber: sourceBal.contractNumber ?? null,
              qualityStatus: sourceBal.qualityStatus || input.qualityStatus,
            },
          ],
        },
      },
    });

    await tx.inventoryTransaction.create({
      data: {
        transactionNumber: `${documentNumber}-OUT`,
        documentId: doc.id,
        partId: part.id,
        materialLotId: sourceBal.materialLotId ?? null,
        physicalCoilId: sourceBal.physicalCoilId ?? null,
        warehouseId: sourceLoc.warehouseId,
        locationId: sourceLoc.id,
        transactionType: 'TRANSFER_OUT',
        quantity: moveQty,
        quantitySigned: -moveQty,
        unitId: part.unitId,
        weightKg: inferredWeight,
        weightKgSigned: -inferredWeight,
        ownership: sourceBal.ownership || input.ownership,
        contractId: sourceBal.contractId ?? null,
        contractNumber: sourceBal.contractNumber ?? null,
        qualityStatus: sourceBal.qualityStatus || input.qualityStatus,
        balanceAfter: srcNextQty,
        balanceKgAfter: srcNextWt,
        transactionDate: now,
        postingStatus: 'POSTED',
        createdByUserId: userId,
      },
    });

    await tx.inventoryTransaction.create({
      data: {
        transactionNumber: `${documentNumber}-IN`,
        documentId: doc.id,
        partId: part.id,
        materialLotId: sourceBal.materialLotId ?? null,
        physicalCoilId: sourceBal.physicalCoilId ?? null,
        warehouseId: targetLoc.warehouseId,
        locationId: targetLoc.id,
        transactionType: 'TRANSFER_IN',
        quantity: moveQty,
        quantitySigned: moveQty,
        unitId: part.unitId,
        weightKg: inferredWeight,
        weightKgSigned: inferredWeight,
        ownership: sourceBal.ownership || input.ownership,
        contractId: sourceBal.contractId ?? null,
        contractNumber: sourceBal.contractNumber ?? null,
        qualityStatus: sourceBal.qualityStatus || input.qualityStatus,
        balanceAfter: tgtNextQty,
        balanceKgAfter: tgtNextWt,
        transactionDate: now,
        postingStatus: 'POSTED',
        createdByUserId: userId,
      },
    });

    if (typeof tx.auditLog?.create === 'function') {
      await tx.auditLog.create({
        data: {
          userId,
          action: 'BIN_TRANSFER_POSTED',
          entityName: 'InventoryDocument',
          entityId: doc.id,
          newValues: {
            documentNumber,
            warehouseId: sourceLoc.warehouseId,
            sourceLocationCode: sourceLoc.code,
            targetLocationCode: targetLoc.code,
            partId: part.id,
            partNumber: part.partNumber,
            quantity: moveQty,
            weightKg: inferredWeight,
            physicalCoilId: input.physicalCoilId || null,
            actorName: input.actorName,
            projectedTargetWeightKg,
            targetMaxCap,
          },
        },
      });
    }

    return {
      documentId: doc.id,
      documentNumber,
      idempotentReplay: false,
      warehouseId: sourceLoc.warehouseId,
      warehouseName: sourceLoc.warehouse?.name || '',
      sourceLocationId: sourceLoc.id,
      sourceLocationCode: sourceLoc.code,
      targetLocationId: targetLoc.id,
      targetLocationCode: targetLoc.code,
      partId: part.id,
      partCode: part.partNumber,
      partName: part.name,
      quantity: moveQty,
      weightKg: inferredWeight,
      physicalCoilId: input.physicalCoilId || null,
      targetWeightAfterKg: projectedTargetWeightKg,
      targetMaxCapacityKg: targetMaxCap,
      transferredAt: now.toISOString(),
    };
  };

  if (typeof prisma.$transaction === 'function') {
    return prisma.$transaction(runInTx, {
      isolationLevel: 'Serializable',
      maxWait: 10000,
      timeout: 20000,
    });
  }
  return runInTx(prisma);
}

/**
 * Recommends picking sources in strict operational priority:
 *  Tier 1: `UsableOffcut` (`AVAILABLE`) matching material grade & thickness (and width >= requiredWidthMm)
 *  Tier 2: `PhysicalCoil` (`PARTIALLY_ISSUED`, `AVAILABLE` quality) ordered by FIFO (`receiptDate ASC`)
 *  Tier 3: `PhysicalCoil` (`AVAILABLE` full coils, `AVAILABLE` quality) ordered by FIFO (`receiptDate ASC`)
 */
export async function suggestPickingSources(
  rawInput: SuggestPickingInput,
): Promise<PickingSuggestionsResponseDto> {
  const parsed = SuggestPickingSchema.safeParse(rawInput);
  if (!parsed.success) {
    throw new WmsOperationError(
      'PICKING_VALIDATION_ERROR',
      422,
      parsed.error.issues[0]?.message || 'پارامترهای پیشنهاد برداشت نامعتبر است.',
    );
  }
  const input = parsed.data;
  const prisma = getDb();

  let targetGrade = input.materialGrade ? input.materialGrade.trim().toUpperCase() : null;
  let targetThickness = input.thicknessMm ?? null;
  const requiredWidth = input.requiredWidthMm ?? null;

  if (input.partId && typeof prisma.part?.findUnique === 'function') {
    const part = await prisma.part.findUnique({
      where: { id: input.partId },
      include: { material: true },
    });
    if (part) {
      if (!targetGrade && part.material?.grade) {
        targetGrade = String(part.material.grade).trim().toUpperCase();
      }
      if (targetThickness == null && part.material?.thicknessMm != null) {
        targetThickness = toNumber(part.material.thicknessMm);
      }
    }
  }

  const [offcuts, coils] = await Promise.all([
    typeof prisma.usableOffcut?.findMany === 'function'
      ? prisma.usableOffcut.findMany({
          where: { status: 'AVAILABLE' },
          orderBy: [{ createdAt: 'asc' }],
        })
      : Promise.resolve([]),
    typeof prisma.physicalCoil?.findMany === 'function'
      ? prisma.physicalCoil.findMany({
          where: {
            qualityStatus: 'AVAILABLE',
            physicalStatus: { in: ['PARTIALLY_ISSUED', 'AVAILABLE'] },
            ...(input.warehouseId ? { warehouseId: input.warehouseId } : {}),
            ...(input.partId ? { OR: [{ partId: input.partId }, { partId: null }] } : {}),
          },
          include: {
            material: true,
            warehouse: true,
            warehouseLocation: true,
          },
          orderBy: [{ receiptDate: 'asc' }, { createdAt: 'asc' }],
        })
      : Promise.resolve([]),
  ]);

  const gradeMatches = (candidateGrade?: string | null): boolean => {
    if (!targetGrade) return true;
    const c = String(candidateGrade || '').trim().toUpperCase();
    if (!c) return false;
    return c === targetGrade || c.includes(targetGrade) || targetGrade.includes(c);
  };

  const thicknessMatches = (candidateMm: number): boolean => {
    if (targetThickness == null) return true;
    return Math.abs(candidateMm - targetThickness) <= THICKNESS_TOLERANCE_MM;
  };

  const widthMatches = (candidateMm: number): boolean => {
    if (requiredWidth == null) return true;
    return candidateMm + EPS >= requiredWidth;
  };

  const matchingOffcuts = (offcuts || [])
    .filter((o: any) => {
      const wt = toNumber(o.weightKg);
      return (
        wt > EPS &&
        gradeMatches(o.materialGrade) &&
        thicknessMatches(toNumber(o.thicknessMm)) &&
        widthMatches(toNumber(o.widthMm))
      );
    })
    .sort((a: any, b: any) => {
      if (requiredWidth != null) {
        const diffA = toNumber(a.widthMm) - requiredWidth;
        const diffB = toNumber(b.widthMm) - requiredWidth;
        if (Math.abs(diffA - diffB) > 1) return diffA - diffB;
      }
      return new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime();
    });

  const matchingCoils = (coils || []).filter((c: any) => {
    const rem = toNumber(c.remainingWeightKg);
    const coilGrade = c.material?.grade || c.materialGrade || '';
    return (
      rem > EPS &&
      (targetGrade ? gradeMatches(coilGrade) : true) &&
      thicknessMatches(toNumber(c.thicknessMm)) &&
      widthMatches(toNumber(c.widthMm))
    );
  });

  const fifoSort = (a: any, b: any) => {
    const da = new Date(a.receiptDate || a.createdAt || 0).getTime();
    const db = new Date(b.receiptDate || b.createdAt || 0).getTime();
    return da - db;
  };

  const partialCoils = matchingCoils
    .filter((c: any) => c.physicalStatus === 'PARTIALLY_ISSUED')
    .sort(fifoSort);
  const fullCoils = matchingCoils
    .filter((c: any) => c.physicalStatus === 'AVAILABLE')
    .sort(fifoSort);

  let remainingNeed = round3(input.requiredWeightKg);
  const suggestions: PickingSuggestionItemDto[] = [];

  for (const o of matchingOffcuts) {
    const avail = round3(toNumber(o.weightKg));
    const pick = round3(Math.min(avail, Math.max(0, remainingNeed)));
    remainingNeed = round3(Math.max(0, remainingNeed - pick));
    suggestions.push({
      priorityTier: 'USABLE_OFFCUT',
      priorityRank: 1,
      priorityLabelFa: PICKING_TIER_LABELS_FA.USABLE_OFFCUT,
      sourceType: 'OFFCUT',
      sourceId: o.id,
      code: o.offcutCode,
      materialGrade: String(o.materialGrade || ''),
      thicknessMm: toNumber(o.thicknessMm),
      widthMm: toNumber(o.widthMm),
      lengthMm: toNumber(o.lengthMm),
      availableWeightKg: avail,
      recommendedPickKg: pick,
      receiptDate: new Date(o.createdAt).toISOString(),
      warehouseCode: o.warehouseCode || 'WH-OFFCUT',
      locationCode: o.rackLocation || null,
      physicalStatus: o.status,
      qualityStatus: 'AVAILABLE',
      ownership: null,
      matchNotes: 'نوار مازاد منطبق با ضخامت و گرید (اولویت اول برای کاهش انباشت پرت)',
    });
  }

  for (const c of partialCoils) {
    const avail = round3(toNumber(c.remainingWeightKg));
    const pick = round3(Math.min(avail, Math.max(0, remainingNeed)));
    remainingNeed = round3(Math.max(0, remainingNeed - pick));
    suggestions.push({
      priorityTier: 'PARTIALLY_ISSUED_COIL',
      priorityRank: 2,
      priorityLabelFa: PICKING_TIER_LABELS_FA.PARTIALLY_ISSUED_COIL,
      sourceType: 'COIL',
      sourceId: c.id,
      code: c.coilPackNumber || c.coilId,
      materialGrade: String(c.material?.grade || c.materialGrade || ''),
      thicknessMm: toNumber(c.thicknessMm),
      widthMm: toNumber(c.widthMm),
      lengthMm: null,
      availableWeightKg: avail,
      recommendedPickKg: pick,
      receiptDate: new Date(c.receiptDate || c.createdAt).toISOString(),
      warehouseCode: c.warehouse?.code || '',
      locationCode: c.warehouseLocation?.code || null,
      physicalStatus: c.physicalStatus,
      qualityStatus: c.qualityStatus,
      ownership: c.ownership || null,
      matchNotes: 'سرکلاف باز (مرتب‌شده بر اساس قدیمی‌ترین تاریخ ورود — FIFO)',
    });
  }

  for (const c of fullCoils) {
    const avail = round3(toNumber(c.remainingWeightKg));
    const pick = round3(Math.min(avail, Math.max(0, remainingNeed)));
    remainingNeed = round3(Math.max(0, remainingNeed - pick));
    suggestions.push({
      priorityTier: 'FULL_COIL',
      priorityRank: 3,
      priorityLabelFa: PICKING_TIER_LABELS_FA.FULL_COIL,
      sourceType: 'COIL',
      sourceId: c.id,
      code: c.coilPackNumber || c.coilId,
      materialGrade: String(c.material?.grade || c.materialGrade || ''),
      thicknessMm: toNumber(c.thicknessMm),
      widthMm: toNumber(c.widthMm),
      lengthMm: null,
      availableWeightKg: avail,
      recommendedPickKg: pick,
      receiptDate: new Date(c.receiptDate || c.createdAt).toISOString(),
      warehouseCode: c.warehouse?.code || '',
      locationCode: c.warehouseLocation?.code || null,
      physicalStatus: c.physicalStatus,
      qualityStatus: c.qualityStatus,
      ownership: c.ownership || null,
      matchNotes: 'کلاف کامل دست‌نخورده (مرتب‌شده بر اساس قدیمی‌ترین تاریخ ورود — FIFO)',
    });
  }

  const coveredWeightKg = round3(
    suggestions.reduce((sum, item) => sum + item.recommendedPickKg, 0),
  );

  return {
    requestedWeightKg: round3(input.requiredWeightKg),
    coveredWeightKg,
    shortageWeightKg: round3(Math.max(0, input.requiredWeightKg - coveredWeightKg)),
    materialGrade: targetGrade,
    thicknessMm: targetThickness,
    requiredWidthMm: requiredWidth,
    offcutCount: matchingOffcuts.length,
    partialCoilCount: partialCoils.length,
    fullCoilCount: fullCoils.length,
    suggestions,
  };
}
