import { ProcessType, RouteStatus, PartCategory, type PrismaClient } from '@prisma/client';
import { getPrismaClient, isDatabaseUrlConfigured } from '../db/prisma';
import type { DieMold, Machine, OperationDefinition, OperationStep, Part, Routing } from '../../types/inventory';
import type {
  AdvancedBomDefinition,
  BomComponentItem,
  BomComponentType,
  JoiningProcessType,
} from '../../types/bomAndParallelFlow';
import {
  computeBomToStockConversion,
  decodeBomUomMetaFromNotes,
  encodeBomUomMetaIntoNotes,
  getUomFullLabelFa,
  isDiscreteCountUnit,
  normalizeUomCode,
  roundQuantityByUom,
} from '../../utils/uomConversion';

export class EngineeringMasterDataError extends Error {
  statusCode: number;
  code: string;

  constructor(message: string, statusCode = 400, code = 'ENGINEERING_MASTER_DATA_ERROR') {
    super(message);
    this.name = 'EngineeringMasterDataError';
    this.statusCode = statusCode;
    this.code = code;
  }
}

let testPrismaOverride: PrismaClient | null = null;

export function __setEngineeringMasterDataPrismaForTests(client: PrismaClient | null): void {
  testPrismaOverride = client;
}

export function isEngineeringPostgresActive(): boolean {
  if (testPrismaOverride) return true;
  return isDatabaseUrlConfigured();
}

function getActivePrisma(): PrismaClient {
  if (testPrismaOverride) return testPrismaOverride;
  return getPrismaClient();
}

const ENGINEERING_TX_OPTIONS = {
  maxWait: 20000,
  timeout: 60000,
};

const VALID_PROCESS_TYPES = new Set<string>([
  'SHEARING',
  'BLANKING',
  'DRAWING',
  'PUNCH_FORM',
  'BENDING',
  'TRIMMING',
  'SPOT_WELD',
  'CO2_WELD',
  'PAINT',
  'ASSEMBLY',
]);

export function resolveProcessType(input: {
  processType?: string;
  category?: string;
  stationType?: string;
  code?: string;
  name?: string;
}): ProcessType {
  const rawPt = String(input.processType || '').trim().toUpperCase();
  if (VALID_PROCESS_TYPES.has(rawPt)) {
    return rawPt as ProcessType;
  }
  const rawCat = String(input.category || '').trim().toUpperCase();
  if (VALID_PROCESS_TYPES.has(rawCat)) {
    return rawCat as ProcessType;
  }

  const combined = `${input.code || ''} ${input.name || ''} ${input.category || ''} ${input.stationType || ''}`.toUpperCase();

  if (combined.includes('BLANK') || combined.includes('بلنک')) return ProcessType.BLANKING;
  if (combined.includes('SHEAR') || combined.includes('برش') || combined.includes('گیوتین') || combined.includes('SLIT')) return ProcessType.SHEARING;
  if (combined.includes('DRAW') || combined.includes('کشش')) return ProcessType.DRAWING;
  if (combined.includes('BEND') || combined.includes('خم') || combined.includes('FLANG') || combined.includes('لبه')) return ProcessType.BENDING;
  if (combined.includes('TRIM') || combined.includes('دوربری') || combined.includes('DEBUR') || combined.includes('پلیسه')) return ProcessType.TRIMMING;
  if (combined.includes('PIERC') || combined.includes('PUNCH') || combined.includes('پانچ') || combined.includes('سوراخ')) return ProcessType.PUNCH_FORM;
  if (combined.includes('CO2') || combined.includes('MAG') || combined.includes('MIG')) return ProcessType.CO2_WELD;
  if (combined.includes('PROJECTION') || combined.includes('پرس‌جوش') || combined.includes('مهره') || combined.includes('WELD') || combined.includes('جوش')) return ProcessType.SPOT_WELD;
  if (combined.includes('ED') || combined.includes('کاتافورز') || combined.includes('GALV') || combined.includes('گالوانیزه') || combined.includes('آبکاری') || combined.includes('PAINT') || combined.includes('COAT') || combined.includes('رنگ') || combined.includes('پوشش') || combined.includes('SURFACE')) return ProcessType.PAINT;
  if (combined.includes('QC') || combined.includes('کیفیت') || combined.includes('بازرسی') || combined.includes('کنترل') || combined.includes('ASSEM') || combined.includes('مونتاژ') || combined.includes('PACK') || combined.includes('بسته')) return ProcessType.ASSEMBLY;

  const cat = String(input.category || '').trim().toUpperCase();
  if (cat === 'SHEARING') return ProcessType.SHEARING;
  if (cat === 'STAMPING' || cat === 'PRESSING') return ProcessType.PUNCH_FORM;
  if (cat === 'BENDING') return ProcessType.BENDING;
  if (cat === 'WELDING') return ProcessType.SPOT_WELD;
  if (cat === 'SURFACE_FINISH' || cat === 'COATING') return ProcessType.PAINT;
  if (cat === 'QC_PACK' || cat === 'QC') return ProcessType.ASSEMBLY;

  return ProcessType.PUNCH_FORM;
}

const LEGACY_COARSE_OPERATION_CATEGORIES = new Set([
  'STAMPING',
  'WELDING',
  'SURFACE_FINISH',
  'QC_PACK',
]);

function normalizeExactProcessCode(raw?: string | null): string {
  return String(raw || '')
    .trim()
    .toUpperCase()
    .replace(/\s+/g, '_');
}

function resolveStoredOperationCategory(
  pt: ProcessType,
  explicitProcessType?: string | null,
  storedCategory?: string | null,
): string {
  const exactPt = normalizeExactProcessCode(explicitProcessType);
  if (exactPt && !LEGACY_COARSE_OPERATION_CATEGORIES.has(exactPt)) {
    return exactPt;
  }
  const exactCat = normalizeExactProcessCode(storedCategory);
  if (exactCat && !LEGACY_COARSE_OPERATION_CATEGORIES.has(exactCat)) {
    return exactCat;
  }
  return String(pt);
}

function inferStationTypeFromProcessType(pt: ProcessType, storedStation?: string | null): string {
  if (storedStation && storedStation.trim()) return storedStation.trim();
  switch (pt) {
    case ProcessType.SHEARING:
      return 'خط برش و گیوتین';
    case ProcessType.SPOT_WELD:
    case ProcessType.CO2_WELD:
      return 'ایستگاه پرس‌جوش و جوشکاری';
    case ProcessType.PAINT:
      return 'خط پوشش و رنگ کاتافورز';
    case ProcessType.ASSEMBLY:
      return 'ایستگاه کنترل کیفیت و بسته‌بندی';
    default:
      return 'خط پرس';
  }
}

export function mapDbOperationToDefinition(row: any): OperationDefinition {
  const enumPt = (row.processType as ProcessType) || ProcessType.PUNCH_FORM;
  const catCode = normalizeExactProcessCode(row.category);
  const effectiveProcessCode =
    catCode && !LEGACY_COARSE_OPERATION_CATEGORIES.has(catCode) ? catCode : String(enumPt);
  return {
    id: String(row.id),
    code: String(row.code),
    name: String(row.name),
    processType: effectiveProcessCode as unknown as OperationDefinition['processType'],
    stationType: inferStationTypeFromProcessType(enumPt, row.stationType),
    cycleTimeSec: Number(row.defaultCycleTimeSec ?? 30),
    setupTimeMin: Number(row.defaultSetupTimeMin ?? 30),
    category: effectiveProcessCode,
    description: row.description ? String(row.description) : undefined,
    active: row.active !== undefined ? Boolean(row.active) : true,
  };
}

// ============================================================================
// PHASE 1A: MASTER OPERATIONS (PostgreSQL `operations` table)
// ============================================================================

export async function listMasterOperationsFromDb(prismaClient?: PrismaClient): Promise<OperationDefinition[]> {
  const prisma = prismaClient || getActivePrisma();
  const rows = await prisma.operation.findMany({
    orderBy: [{ code: 'asc' }],
  });
  return rows.map(mapDbOperationToDefinition);
}

export async function upsertMasterOperationInDb(
  payload: Partial<OperationDefinition> & { processType?: string; isActive?: boolean },
  existingId?: string,
  prismaClient?: PrismaClient,
  options?: { mergeOnCodeMatch?: boolean }
): Promise<OperationDefinition> {
  const prisma = prismaClient || getActivePrisma();
  const code = String(payload.code || '').trim();
  const name = String(payload.name || '').trim();

  if (!code) {
    throw new EngineeringMasterDataError('کد عملیات (code) الزامی است.', 400, 'OPERATION_CODE_REQUIRED');
  }
  if (!name) {
    throw new EngineeringMasterDataError('عنوان عملیات (name) الزامی است.', 400, 'OPERATION_NAME_REQUIRED');
  }

  const cycleTimeSec = payload.cycleTimeSec !== undefined ? Number(payload.cycleTimeSec) : 30;
  const setupTimeMin = payload.setupTimeMin !== undefined ? Number(payload.setupTimeMin) : 30;
  if (!Number.isFinite(cycleTimeSec) || cycleTimeSec < 0) {
    throw new EngineeringMasterDataError('زمان سیکل استاندارد عملیات باید عددی غیرمنفی باشد.', 400, 'INVALID_CYCLE_TIME');
  }
  if (!Number.isFinite(setupTimeMin) || setupTimeMin < 0) {
    throw new EngineeringMasterDataError('زمان ستاپ عملیات باید عددی غیرمنفی باشد.', 400, 'INVALID_SETUP_TIME');
  }

  const processType = resolveProcessType({
    processType: payload.processType,
    category: payload.category,
    stationType: payload.stationType,
    code,
    name,
  });
  const category = resolveStoredOperationCategory(
    processType,
    payload.processType ? String(payload.processType) : undefined,
    payload.category ? String(payload.category) : undefined,
  );
  const stationType = inferStationTypeFromProcessType(processType, payload.stationType);
  const active =
    payload.active !== undefined
      ? Boolean(payload.active)
      : payload.isActive !== undefined
        ? Boolean(payload.isActive)
        : true;

  const mergeOnCodeMatch = Boolean(options?.mergeOnCodeMatch);

  const runUpsert = async (tx: Pick<PrismaClient, 'operation'>) => {
    const targetId = existingId || (payload.id ? String(payload.id).trim() : undefined);

    const existingByCode =
      (await tx.operation.findFirst({ where: { code } })) ||
      (await tx.operation.findFirst({
        where: { code: { equals: code, mode: 'insensitive' } },
      }));

    // In cross-DB sync mode, natural key `code` is authoritative: merge into the existing DB row
    // even if its UUID differs from the source database (e.g. seeded OP_10 / OP_20).
    if (mergeOnCodeMatch && existingByCode) {
      const updated = await tx.operation.update({
        where: { id: existingByCode.id },
        data: {
          name,
          processType,
          stationType,
          defaultCycleTimeSec: Math.round(cycleTimeSec),
          defaultSetupTimeMin: Math.round(setupTimeMin),
          category,
          description: payload.description ?? existingByCode.description ?? null,
          active,
        },
      });
      return mapDbOperationToDefinition(updated);
    }

    if (targetId) {
      const existingById = await tx.operation.findFirst({
        where: { id: targetId },
      });

      if (existingByCode && existingById && existingByCode.id !== existingById.id) {
        throw new EngineeringMasterDataError(
          `کد عملیات "${code}" قبلاً برای عملیات دیگری ثبت شده است.`,
          409,
          'DUPLICATE_OPERATION_CODE'
        );
      }

      if (existingById) {
        const updated = await tx.operation.update({
          where: { id: existingById.id },
          data: {
            code,
            name,
            processType,
            stationType,
            defaultCycleTimeSec: Math.round(cycleTimeSec),
            defaultSetupTimeMin: Math.round(setupTimeMin),
            category,
            description: payload.description ?? existingById.description ?? null,
            active,
          },
        });
        return mapDbOperationToDefinition(updated);
      }
    }

    if (existingByCode) {
      if (existingId && existingByCode.id !== existingId) {
        throw new EngineeringMasterDataError(
          `کد عملیات "${code}" قبلاً در پایگاه داده ثبت شده است.`,
          409,
          'DUPLICATE_OPERATION_CODE'
        );
      }
      const updated = await tx.operation.update({
        where: { id: existingByCode.id },
        data: {
          name,
          processType,
          stationType,
          defaultCycleTimeSec: Math.round(cycleTimeSec),
          defaultSetupTimeMin: Math.round(setupTimeMin),
          category,
          description: payload.description ?? existingByCode.description ?? null,
          active,
        },
      });
      return mapDbOperationToDefinition(updated);
    }

    const created = await tx.operation.create({
      data: {
        id: targetId || `OP-MST-${Date.now()}`,
        code,
        name,
        processType,
        stationType,
        defaultCycleTimeSec: Math.round(cycleTimeSec),
        defaultSetupTimeMin: Math.round(setupTimeMin),
        category,
        description: payload.description ?? null,
        active,
      },
    });
    return mapDbOperationToDefinition(created);
  };

  if (mergeOnCodeMatch) {
    return runUpsert(prisma);
  }
  return prisma.$transaction(tx => runUpsert(tx), ENGINEERING_TX_OPTIONS);
}

export async function deleteMasterOperationInDb(
  idOrCode: string,
  prismaClient?: PrismaClient
): Promise<{ deletedId: string; code: string }> {
  const prisma = prismaClient || getActivePrisma();
  const target = String(idOrCode || '').trim();
  if (!target) {
    throw new EngineeringMasterDataError('شناسه عملیات جهت حذف الزامی است.', 400, 'OPERATION_ID_REQUIRED');
  }

  return prisma.$transaction(async tx => {
    const existing = await tx.operation.findFirst({
      where: {
        OR: [{ id: target }, { code: target }],
      },
    });

    if (!existing) {
      throw new EngineeringMasterDataError('عملیات مورد نظر در پایگاه داده یافت نشد.', 404, 'OPERATION_NOT_FOUND');
    }

    const routeRefCount = await tx.routeOperation.count({
      where: { operationId: existing.id },
    });
    if (routeRefCount > 0) {
      throw new EngineeringMasterDataError(
        `عملیات "${existing.name}" (${existing.code}) در ${routeRefCount} مرحله از مسیرهای تولید (Routing) استفاده شده و قابل حذف نیست.`,
        409,
        'OPERATION_REFERENCED_IN_ROUTING'
      );
    }

    const prodOpRefCount = await tx.productionOperation.count({
      where: { operationId: existing.id },
    });
    if (prodOpRefCount > 0) {
      throw new EngineeringMasterDataError(
        `عملیات "${existing.name}" (${existing.code}) دارای سابقه در عملیات تولید کارگاه است و قابل حذف نیست.`,
        409,
        'OPERATION_REFERENCED_IN_PRODUCTION'
      );
    }

    await tx.operation.delete({
      where: { id: existing.id },
    });

    return { deletedId: existing.id, code: existing.code };
  }, ENGINEERING_TX_OPTIONS);
}

// ============================================================================
// HELPER: ENSURE/RESOLVE PART IN POSTGRESQL `parts` TABLE
// ============================================================================

async function resolveOrSyncPartInTx(
  tx: any,
  identifier: { partId?: string; partCode?: string; partName?: string; carModel?: string; category?: string; unit?: string },
  fallbackParts?: Part[]
): Promise<any> {
  const rawId = String(identifier.partId || '').trim();
  const rawCode = String(identifier.partCode || '').trim();

  if (!rawId && !rawCode) {
    throw new EngineeringMasterDataError('شناسه یا کد قطعه (partId / partCode) الزامی است.', 400, 'PART_IDENTIFIER_REQUIRED');
  }

  const orClauses: any[] = [];
  if (rawId) {
    orClauses.push({ id: rawId }, { partNumber: rawId });
  }
  if (rawCode && rawCode !== rawId) {
    orClauses.push({ partNumber: rawCode }, { id: rawCode });
  }

  let dbPart = await tx.part.findFirst({
    where: { OR: orClauses },
  });

  if (dbPart) {
    return dbPart;
  }

  // Check if part exists in fallbackParts catalog and sync it to PostgreSQL `parts`
  if (Array.isArray(fallbackParts) && fallbackParts.length > 0) {
    const matched = fallbackParts.find(
      p =>
        (rawId && (p.id === rawId || p.code === rawId)) ||
        (rawCode && (p.code === rawCode || p.id === rawCode))
    );
    if (matched) {
      const uomCode = normalizeUomCode(matched.unit || identifier.unit || 'PCS');
      let uom = await tx.unitOfMeasure.findFirst({ where: { code: uomCode } });
      if (!uom) {
        uom = await tx.unitOfMeasure.create({
          data: {
            id: `UNIT-${uomCode}`,
            code: uomCode,
            name: getUomFullLabelFa(uomCode),
            symbol: uomCode,
            isBase: uomCode === 'KG' || uomCode === 'PCS' || uomCode === 'M',
            active: true,
          },
        });
      }

      const mapCategory = (cat?: string): PartCategory => {
        const upper = String(cat || '').toUpperCase();
        if (upper === 'RAW_MATERIAL' || upper.includes('RAW')) return PartCategory.RAW_MATERIAL;
        if (upper === 'WIP' || upper === 'WIP_PART' || upper === 'SEMI_FINISHED') return PartCategory.WIP_PART;
        if (upper === 'FINISHED_GOOD' || upper === 'FINAL_PRODUCT') return PartCategory.FINISHED_GOOD;
        if (upper === 'FASTENER' || upper === 'CONSUMABLE') return PartCategory.CONSUMABLE;
        return PartCategory.FINISHED_GOOD;
      };

      dbPart = await tx.part.create({
        data: {
          id: matched.id,
          partNumber: matched.code,
          name: matched.name,
          category: mapCategory(matched.category),
          unitId: uom.id,
          carModel: matched.carModel || identifier.carModel || null,
          weightNetKg: Number(matched.weightPerUnitKg ?? 0),
          weightGrossKg: Number(matched.weightPerUnitKg ?? 0),
          minSafetyStock: Number(matched.minStock ?? 0),
          active: true,
        },
      });
      return dbPart;
    }
  }

  throw new EngineeringMasterDataError(
    `قطعه با شناسه/کد "${rawCode || rawId}" در جدول قطعات (parts) پایگاه داده یافت نشد.`,
    404,
    'PART_NOT_FOUND'
  );
}

// ============================================================================
// PHASE 1B: MANUFACTURING ROUTINGS (`part_routes` + `route_operations`)
// ============================================================================

export type PersistedRouting = Routing & {
  carModel?: string;
  isActive: boolean;
  status: string;
  totalCycleTimeSec: number;
  totalSetupTimeMin: number;
};

export interface RouteStepExtendedMeta {
  customProcessType?: string;
  description?: string;
  isSharedOperation?: boolean;
  sharedPartId?: string;
  sharedPartCode?: string;
  sharedPartName?: string;
  sharedYieldRatio?: number;
  sharedOperationNotes?: string;
  autoReceiptEnabled?: boolean;
  autoReceiptTrigger?: 'ON_PRODUCTION_REPORT' | 'ON_STEP_COMPLETE';
  autoReceiptTargetType?: 'SAME_PART' | 'CUSTOM_PART';
  autoReceiptPartId?: string;
  autoReceiptPartCode?: string;
  autoReceiptPartName?: string;
  autoReceiptCategory?: 'AUTO' | 'FINISHED_GOOD' | 'WIP_PART';
  autoReceiptWarehouseId?: string;
  autoReceiptWarehouseCode?: string;
  autoReceiptYieldRatio?: number;
  autoReceiptNotes?: string;
  isCuttingOperation?: boolean;
  cuttingRole?: 'PRIMARY_MATERIAL_CUT' | 'SECONDARY_SUB_CUT';
  consumesRawMaterial?: boolean;
  cuttingDimensionMm?: number | null;
  cuttingSideCutMm?: number | null;
  cuttingPiecesPerStrip?: number | null;
  cuttingNotes?: string;
}

const STEP_META_PREFIX = '\n<!--KPIMS_STEP_META:';
const STEP_META_SUFFIX = '-->';

export function parseStepMetaFromRouteNotes(rawNotes?: string | null): {
  cleanNotes: string;
  stepMetaByNumber: Record<number, RouteStepExtendedMeta>;
} {
  const text = typeof rawNotes === 'string' ? rawNotes : '';
  const startIdx = text.indexOf(STEP_META_PREFIX);
  if (startIdx === -1) {
    return { cleanNotes: text, stepMetaByNumber: {} };
  }
  const endIdx = text.indexOf(STEP_META_SUFFIX, startIdx + STEP_META_PREFIX.length);
  if (endIdx === -1) {
    return { cleanNotes: text.slice(0, startIdx).trimEnd(), stepMetaByNumber: {} };
  }
  const jsonText = text.slice(startIdx + STEP_META_PREFIX.length, endIdx);
  const cleanNotes = `${text.slice(0, startIdx)}${text.slice(endIdx + STEP_META_SUFFIX.length)}`.trim();
  try {
    const parsed = JSON.parse(jsonText);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      const normalized: Record<number, RouteStepExtendedMeta> = {};
      for (const [k, v] of Object.entries(parsed)) {
        const numKey = Number(k);
        if (Number.isFinite(numKey) && v && typeof v === 'object') {
          normalized[numKey] = v as RouteStepExtendedMeta;
        }
      }
      return { cleanNotes, stepMetaByNumber: normalized };
    }
  } catch {
    // ignore malformed metadata block
  }
  return { cleanNotes, stepMetaByNumber: {} };
}

export function encodeStepMetaIntoRouteNotes(
  userNotes: string | null | undefined,
  rawSteps: Array<Record<string, any>>,
): string | null {
  const { cleanNotes } = parseStepMetaFromRouteNotes(userNotes);
  const stepMeta: Record<number, RouteStepExtendedMeta> = {};
  for (const step of rawSteps || []) {
    const stepNum = Math.round(Number(step.stepNumber));
    if (!Number.isFinite(stepNum) || stepNum <= 0) continue;
    const isShared = Boolean(step.isSharedOperation);
    const isAutoReceipt = Boolean(step.autoReceiptEnabled);
    const isCutting = Boolean(step.isCuttingOperation);
    const desc = typeof step.description === 'string' ? step.description.trim() : '';
    const sharedNotes = typeof step.sharedOperationNotes === 'string' ? step.sharedOperationNotes.trim() : '';
    const autoReceiptNotes = typeof step.autoReceiptNotes === 'string' ? step.autoReceiptNotes.trim() : '';
    const cuttingNotes = typeof step.cuttingNotes === 'string' ? step.cuttingNotes.trim() : '';
    const rawStepPt = normalizeExactProcessCode(step.processType);
    const customProcessType =
      rawStepPt && !VALID_PROCESS_TYPES.has(rawStepPt) && !LEGACY_COARSE_OPERATION_CATEGORIES.has(rawStepPt)
        ? rawStepPt
        : '';
    if (customProcessType || isShared || isAutoReceipt || isCutting || desc || sharedNotes || autoReceiptNotes || cuttingNotes) {
      stepMeta[stepNum] = {
        ...(customProcessType ? { customProcessType } : {}),
        ...(desc ? { description: desc } : {}),
        ...(isShared
          ? {
              isSharedOperation: true,
              sharedPartId: step.sharedPartId ? String(step.sharedPartId).trim() : undefined,
              sharedPartCode: step.sharedPartCode ? String(step.sharedPartCode).trim() : undefined,
              sharedPartName: step.sharedPartName ? String(step.sharedPartName).trim() : undefined,
              sharedYieldRatio:
                Number.isFinite(Number(step.sharedYieldRatio)) && Number(step.sharedYieldRatio) > 0
                  ? Number(step.sharedYieldRatio)
                  : 1,
              ...(sharedNotes ? { sharedOperationNotes: sharedNotes } : {}),
            }
          : {}),
        ...(isAutoReceipt
          ? {
              autoReceiptEnabled: true,
              autoReceiptTrigger:
                step.autoReceiptTrigger === 'ON_STEP_COMPLETE' ? 'ON_STEP_COMPLETE' : 'ON_PRODUCTION_REPORT',
              autoReceiptTargetType: step.autoReceiptTargetType === 'CUSTOM_PART' ? 'CUSTOM_PART' : 'SAME_PART',
              ...(step.autoReceiptTargetType === 'CUSTOM_PART'
                ? {
                    autoReceiptPartId: step.autoReceiptPartId ? String(step.autoReceiptPartId).trim() : undefined,
                    autoReceiptPartCode: step.autoReceiptPartCode ? String(step.autoReceiptPartCode).trim() : undefined,
                    autoReceiptPartName: step.autoReceiptPartName ? String(step.autoReceiptPartName).trim() : undefined,
                  }
                : {}),
              autoReceiptCategory:
                step.autoReceiptCategory === 'FINISHED_GOOD' || step.autoReceiptCategory === 'WIP_PART'
                  ? step.autoReceiptCategory
                  : 'AUTO',
              ...(step.autoReceiptWarehouseId
                ? { autoReceiptWarehouseId: String(step.autoReceiptWarehouseId).trim() }
                : {}),
              ...(step.autoReceiptWarehouseCode
                ? { autoReceiptWarehouseCode: String(step.autoReceiptWarehouseCode).trim() }
                : {}),
              autoReceiptYieldRatio:
                Number.isFinite(Number(step.autoReceiptYieldRatio)) && Number(step.autoReceiptYieldRatio) > 0
                  ? Number(step.autoReceiptYieldRatio)
                  : 1,
              ...(autoReceiptNotes ? { autoReceiptNotes } : {}),
            }
          : {}),
        ...(isCutting
          ? {
              isCuttingOperation: true,
              cuttingRole:
                step.cuttingRole === 'SECONDARY_SUB_CUT' ? 'SECONDARY_SUB_CUT' : 'PRIMARY_MATERIAL_CUT',
              consumesRawMaterial:
                step.cuttingRole === 'SECONDARY_SUB_CUT'
                  ? Boolean(step.consumesRawMaterial === true)
                  : step.consumesRawMaterial !== false,
              ...(Number.isFinite(Number(step.cuttingDimensionMm)) && Number(step.cuttingDimensionMm) > 0
                ? { cuttingDimensionMm: Number(step.cuttingDimensionMm) }
                : {}),
              ...(Number.isFinite(Number(step.cuttingSideCutMm)) && Number(step.cuttingSideCutMm) >= 0
                ? { cuttingSideCutMm: Number(step.cuttingSideCutMm) }
                : {}),
              ...(Number.isFinite(Number(step.cuttingPiecesPerStrip)) && Number(step.cuttingPiecesPerStrip) > 0
                ? { cuttingPiecesPerStrip: Number(step.cuttingPiecesPerStrip) }
                : {}),
              ...(cuttingNotes ? { cuttingNotes } : {}),
            }
          : {}),
      };
    }
  }
  const hasMeta = Object.keys(stepMeta).length > 0;
  if (!hasMeta) {
    return cleanNotes || null;
  }
  const encoded = `${STEP_META_PREFIX}${JSON.stringify(stepMeta)}${STEP_META_SUFFIX}`;
  return cleanNotes ? `${cleanNotes}${encoded}` : encoded.trimStart();
}

export function mapDbPartRouteToRouting(route: any): PersistedRouting {
  const rawOps = Array.isArray(route.operations) ? [...route.operations] : [];
  rawOps.sort((a, b) => Number(a.stepNumber) - Number(b.stepNumber));
  const { cleanNotes, stepMetaByNumber } = parseStepMetaFromRouteNotes(route.notes);

  const operations: Array<OperationStep & Record<string, any>> = rawOps.map((ro: any, index: number) => {
    const op = ro.operation || {};
    const machine = ro.machine || null;
    const die = ro.die || null;
    const stepNum = Number(ro.stepNumber);
    const prevStep = index > 0 ? Number(rawOps[index - 1].stepNumber) : undefined;
    const meta = stepMetaByNumber[stepNum] || {};
    const opCatCode = normalizeExactProcessCode(op.category);
    const processType = (
      meta.customProcessType ||
      (opCatCode && !LEGACY_COARSE_OPERATION_CATEGORIES.has(opCatCode) ? opCatCode : null) ||
      String(op.processType || 'PUNCH_FORM')
    ) as any;
    const stepCode = String(ro.stepCode || op.code || `OP${stepNum}`);
    const stepName = String(ro.stepName || op.name || `مرحله ${stepNum}`);
    const setupTimeMin = Number(ro.setupTimeMin ?? 30);
    const standardCycleTimeSec = Number(ro.standardCycleTimeSec ?? 45);
    const scrapNormPercent = Number(ro.scrapNormPercent ?? 1.5);
    const transferBatchQty = Number(ro.transferBatchQty ?? 100);

    return {
      id: String(ro.id),
      stepNumber: stepNum,
      stepCode,
      stepName,
      operationId: String(ro.operationId),
      operationCode: stepCode,
      operationName: stepName,
      processType,
      workstation: String(machine?.name || op.stationType || op.name || 'ایستگاه تولید'),
      machineId: ro.machineId ? String(ro.machineId) : undefined,
      machineName: machine?.name ? String(machine.name) : undefined,
      dieMoldId: ro.dieId ? String(ro.dieId) : undefined,
      dieMoldName: die?.name ? String(die.name) : undefined,
      requiredTonnage: die?.tonnageRequired ? Number(die.tonnageRequired) : undefined,
      setupTimeMin,
      standardCycleTimeSec,
      cycleTimeSec: standardCycleTimeSec,
      scrapNormPercent,
      batchTransferQty: transferBatchQty,
      transferBatchQty,
      inputPartId: ro.inputPartId ? String(ro.inputPartId) : null,
      inputPartCode: ro.inputPart?.partNumber ? String(ro.inputPart.partNumber) : null,
      inputPartName: ro.inputPart?.name ? String(ro.inputPart.name) : null,
      outputPartId: ro.outputPartId ? String(ro.outputPartId) : null,
      outputPartCode: ro.outputPart?.partNumber ? String(ro.outputPart.partNumber) : null,
      outputPartName: ro.outputPart?.name ? String(ro.outputPart.name) : null,
      transformationRatio:
        ro.transformationRatio != null && Number(ro.transformationRatio) > 0
          ? Number(ro.transformationRatio)
          : null,
      predecessorSteps: prevStep !== undefined ? [prevStep] : [],
      description: meta.description || '',
      isSharedOperation: Boolean(meta.isSharedOperation),
      sharedPartId: meta.sharedPartId || '',
      sharedPartCode: meta.sharedPartCode || '',
      sharedPartName: meta.sharedPartName || '',
      sharedYieldRatio: meta.sharedYieldRatio ?? 1,
      sharedOperationNotes: meta.sharedOperationNotes || '',
      autoReceiptEnabled: Boolean(meta.autoReceiptEnabled),
      autoReceiptTrigger:
        meta.autoReceiptTrigger === 'ON_STEP_COMPLETE' ? 'ON_STEP_COMPLETE' : 'ON_PRODUCTION_REPORT',
      autoReceiptTargetType: meta.autoReceiptTargetType === 'CUSTOM_PART' ? 'CUSTOM_PART' : 'SAME_PART',
      autoReceiptPartId: meta.autoReceiptPartId || '',
      autoReceiptPartCode: meta.autoReceiptPartCode || '',
      autoReceiptPartName: meta.autoReceiptPartName || '',
      autoReceiptCategory:
        meta.autoReceiptCategory === 'FINISHED_GOOD' || meta.autoReceiptCategory === 'WIP_PART'
          ? meta.autoReceiptCategory
          : 'AUTO',
      autoReceiptWarehouseId: meta.autoReceiptWarehouseId || '',
      autoReceiptWarehouseCode: meta.autoReceiptWarehouseCode || '',
      autoReceiptYieldRatio: meta.autoReceiptYieldRatio ?? 1,
      autoReceiptNotes: meta.autoReceiptNotes || '',
      isCuttingOperation: Boolean(meta.isCuttingOperation),
      cuttingRole:
        meta.cuttingRole === 'SECONDARY_SUB_CUT' ? 'SECONDARY_SUB_CUT' : 'PRIMARY_MATERIAL_CUT',
      consumesRawMaterial:
        meta.isCuttingOperation
          ? meta.consumesRawMaterial !== undefined
            ? Boolean(meta.consumesRawMaterial)
            : meta.cuttingRole !== 'SECONDARY_SUB_CUT'
          : undefined,
      cuttingDimensionMm: meta.cuttingDimensionMm ?? null,
      cuttingSideCutMm: meta.cuttingSideCutMm ?? null,
      cuttingPiecesPerStrip: meta.cuttingPiecesPerStrip ?? null,
      cuttingNotes: meta.cuttingNotes || '',
    };
  });

  const totalCycleTimeSec = operations.reduce((acc, s) => acc + Number(s.standardCycleTimeSec || 0), 0);
  const totalSetupTimeMin = operations.reduce((acc, s) => acc + Number(s.setupTimeMin || 0), 0);
  const statusStr = route.status ? String(route.status) : 'ACTIVE';

  return {
    id: String(route.id),
    partId: String(route.partId),
    partCode: String(route.part?.partNumber || route.partCode || ''),
    partName: String(route.part?.name || route.partName || ''),
    carModel: String(route.part?.carModel || route.carModel || 'عمومی'),
    version: String(route.version || 'V1.0'),
    isActive: statusStr === 'ACTIVE',
    status: statusStr,
    operations,
    notes: cleanNotes,
    isDemo: false,
    totalCycleTimeSec,
    totalSetupTimeMin,
    createdAt: route.createdAt
      ? route.createdAt instanceof Date
        ? route.createdAt.toISOString()
        : String(route.createdAt)
      : new Date().toISOString(),
    updatedAt: route.updatedAt
      ? route.updatedAt instanceof Date
        ? route.updatedAt.toISOString()
        : String(route.updatedAt)
      : new Date().toISOString(),
  };
}

export async function listRoutingsFromDb(
  filter?: { partId?: string; partCode?: string; onlyActive?: boolean },
  prismaClient?: PrismaClient
): Promise<PersistedRouting[]> {
  const prisma = prismaClient || getActivePrisma();
  const routes = await prisma.partRoute.findMany({
    include: {
      part: true,
      operations: {
        include: {
          operation: true,
          machine: true,
          die: true,
          inputPart: { select: { id: true, partNumber: true, name: true } },
          outputPart: { select: { id: true, partNumber: true, name: true } },
        },
        orderBy: { stepNumber: 'asc' },
      },
    },
    orderBy: [{ updatedAt: 'desc' }],
  });

  let mapped = routes.map(mapDbPartRouteToRouting);

  if (filter?.partId || filter?.partCode) {
    const pid = String(filter.partId || '').trim();
    const pcode = String(filter.partCode || '').trim();
    mapped = mapped.filter(
      r =>
        (pid && (r.partId === pid || r.partCode === pid)) ||
        (pcode && (r.partCode === pcode || r.partId === pcode))
    );
  }
  if (filter?.onlyActive) {
    mapped = mapped.filter(r => r.isActive);
  }
  return mapped;
}

export async function getRoutingByIdFromDb(
  id: string,
  prismaClient?: PrismaClient
): Promise<PersistedRouting | null> {
  const prisma = prismaClient || getActivePrisma();
  const route = await prisma.partRoute.findFirst({
    where: { id },
    include: {
      part: true,
      operations: {
        include: {
          operation: true,
          machine: true,
          die: true,
          inputPart: { select: { id: true, partNumber: true, name: true } },
          outputPart: { select: { id: true, partNumber: true, name: true } },
        },
        orderBy: { stepNumber: 'asc' },
      },
    },
  });
  return route ? mapDbPartRouteToRouting(route) : null;
}

export async function upsertRoutingInDb(
  payload: Partial<PersistedRouting> & { operations?: Array<Record<string, any>> },
  existingId?: string,
  fallbackParts?: Part[],
  prismaClient?: PrismaClient,
  fallbackCatalogs?: { machines?: Machine[]; dies?: DieMold[] }
): Promise<PersistedRouting> {
  const prisma = prismaClient || getActivePrisma();
  const rawSteps = Array.isArray(payload.operations) ? payload.operations : [];

  if (!payload.partId && !payload.partCode) {
    throw new EngineeringMasterDataError(
      'انتخاب قطعه (partId / partCode) برای مسیر تولید الزامی است.',
      400,
      'ROUTING_PART_REQUIRED'
    );
  }

  if (rawSteps.length === 0) {
    throw new EngineeringMasterDataError(
      'مسیر تولید (Routing) باید حداقل دارای یک مرحله عملیات باشد.',
      400,
      'ROUTING_OPERATIONS_REQUIRED'
    );
  }

  const seenStepNumbers = new Set<number>();
  for (const step of rawSteps) {
    const stepNum = Number(step.stepNumber);
    if (!Number.isFinite(stepNum) || stepNum <= 0) {
      throw new EngineeringMasterDataError(
        'شماره مرحله عملیات (stepNumber) باید عددی مثبت باشد.',
        400,
        'INVALID_STEP_NUMBER'
      );
    }
    if (seenStepNumbers.has(stepNum)) {
      throw new EngineeringMasterDataError(
        `شماره مرحله تکراری (${stepNum}) در یک مسیر تولید مجاز نیست.`,
        400,
        'DUPLICATE_STEP_NUMBER'
      );
    }
    seenStepNumbers.add(stepNum);

    const cycleSec = Number(step.standardCycleTimeSec ?? step.cycleTimeSec ?? 30);
    const setupMin = Number(step.setupTimeMin ?? 30);
    if (!Number.isFinite(cycleSec) || cycleSec <= 0) {
      throw new EngineeringMasterDataError(
        `زمان سیکل در مرحله ${stepNum} باید بزرگتر از صفر باشد.`,
        400,
        'INVALID_STEP_CYCLE_TIME'
      );
    }
    if (!Number.isFinite(setupMin) || setupMin < 0) {
      throw new EngineeringMasterDataError(
        `زمان ستاپ در مرحله ${stepNum} نمی‌تواند منفی باشد.`,
        400,
        'INVALID_STEP_SETUP_TIME'
      );
    }
  }

  return prisma.$transaction(async tx => {
    const part = await resolveOrSyncPartInTx(
      tx,
      {
        partId: payload.partId,
        partCode: payload.partCode,
        partName: payload.partName,
        carModel: payload.carModel,
      },
      fallbackParts
    );

    const version = String(payload.version || 'V1.0').trim() || 'V1.0';
    const isActive = payload.isActive !== undefined ? Boolean(payload.isActive) : true;
    const status: RouteStatus =
      payload.status === 'DRAFT'
        ? RouteStatus.DRAFT
        : payload.status === 'OBSOLETE' || !isActive
          ? RouteStatus.OBSOLETE
          : RouteStatus.ACTIVE;

    const targetRouteId = existingId || (payload.id ? String(payload.id).trim() : undefined);

    let existingRoute = targetRouteId
      ? await tx.partRoute.findFirst({ where: { id: targetRouteId } })
      : null;

    const existingByPartVersion = await tx.partRoute.findFirst({
      where: {
        partId: part.id,
        version,
      },
    });

    if (existingRoute && existingByPartVersion && existingRoute.id !== existingByPartVersion.id) {
      throw new EngineeringMasterDataError(
        `برای قطعه "${part.partNumber}" مسیر تولید دیگری با نسخه "${version}" از قبل وجود دارد.`,
        409,
        'DUPLICATE_PART_ROUTE_VERSION'
      );
    }

    if (!existingRoute && existingByPartVersion) {
      existingRoute = existingByPartVersion;
    }

    const encodedRouteNotes = encodeStepMetaIntoRouteNotes(
      payload.notes !== undefined ? payload.notes : existingRoute?.notes ?? null,
      rawSteps,
    );

    const routeRecord = existingRoute
      ? await tx.partRoute.update({
          where: { id: existingRoute.id },
          data: {
            partId: part.id,
            version,
            status,
            isDefault: isActive,
            notes: encodedRouteNotes,
          },
        })
      : await tx.partRoute.create({
          data: {
            id: targetRouteId || `RT-${part.partNumber}-${Date.now()}`,
            partId: part.id,
            version,
            status,
            isDefault: isActive,
            notes: encodedRouteNotes,
          },
        });

    // Preload master catalogs & current route operations once per transaction to avoid N+1 remote roundtrips
    const sortedSteps = [...rawSteps].sort((a, b) => Number(a.stepNumber) - Number(b.stepNumber));
    const keptStepNumbers: number[] = [];

    const [allOpsInDb, allMachinesInDb, allDiesInDb, currentRouteStepsInDb] = await Promise.all([
      tx.operation.findMany(),
      tx.machine.findMany(),
      tx.die.findMany(),
      tx.routeOperation.findMany({ where: { routeId: routeRecord.id } }),
    ]);

    const opsList: any[] = Array.isArray(allOpsInDb) ? [...allOpsInDb] : [];
    const machineList: any[] = Array.isArray(allMachinesInDb) ? [...allMachinesInDb] : [];
    const dieList: any[] = Array.isArray(allDiesInDb) ? [...allDiesInDb] : [];
    const routeStepByNum = new Map<number, any>(
      (Array.isArray(currentRouteStepsInDb) ? currentRouteStepsInDb : []).map((rs: any) => [Number(rs.stepNumber), rs]),
    );
    const ensuredCapKeys = new Set<string>();

    for (const step of sortedSteps) {
      const stepNumber = Math.round(Number(step.stepNumber));
      keptStepNumbers.push(stepNumber);

      const rawOpId = String(step.operationId || '').trim();
      const rawStepCode = String(step.stepCode || step.operationCode || rawOpId || `OP${stepNumber}`).trim();
      const rawStepName = String(step.stepName || step.operationName || `عملیات مرحله ${stepNumber}`).trim();
      const processType = resolveProcessType({
        processType: step.processType,
        name: rawStepName,
        code: rawStepCode,
        stationType: step.workstation,
      });

      let dbOp =
        opsList.find(o => String(o.name || '').trim() === rawStepName && o.processType === processType) ||
        opsList.find(o => String(o.name || '').trim() === rawStepName) ||
        (rawOpId ? opsList.find(o => o.id === rawOpId && o.processType === processType) : undefined) ||
        opsList.find(
          o =>
            (o.code === rawStepCode || o.code === rawOpId) &&
            o.processType === processType &&
            (!rawStepName || String(o.name || '').trim() === rawStepName),
        ) ||
        null;

      if (!dbOp) {
        const codeTakenByOther = opsList.some(o => o.code === rawStepCode);
        const opCodeToCreate = !codeTakenByOther && rawStepCode
          ? rawStepCode
          : `OP-${part.partNumber}-${stepNumber}`;
        const opIdToCreate =
          rawOpId && !rawOpId.includes(' ') && !opsList.some(o => o.id === rawOpId)
            ? rawOpId
            : `OP-MST-${part.partNumber}-${stepNumber}`;
        const exactStepCategory = resolveStoredOperationCategory(
          processType,
          step.processType ? String(step.processType) : undefined,
        );
        dbOp = await tx.operation.upsert({
          where: { code: opCodeToCreate },
          update: {
            name: rawStepName,
            processType,
            stationType: step.workstation || inferStationTypeFromProcessType(processType),
            defaultCycleTimeSec: Math.round(Number(step.standardCycleTimeSec ?? step.cycleTimeSec ?? 30)),
            defaultSetupTimeMin: Math.round(Number(step.setupTimeMin ?? 30)),
            category: exactStepCategory,
            active: true,
          },
          create: {
            id: opIdToCreate,
            code: opCodeToCreate,
            name: rawStepName,
            processType,
            stationType: step.workstation || inferStationTypeFromProcessType(processType),
            defaultCycleTimeSec: Math.round(Number(step.standardCycleTimeSec ?? step.cycleTimeSec ?? 30)),
            defaultSetupTimeMin: Math.round(Number(step.setupTimeMin ?? 30)),
            category: exactStepCategory,
            active: true,
          },
        });
        opsList.push(dbOp);
      }

      // Optional machine FK resolution (from preloaded catalog, syncing missing machine if needed)
      let resolvedMachineId: string | null = null;
      const rawMachineKey = String(step.machineId || '').trim();
      if (rawMachineKey) {
        const rawMachineUpper = rawMachineKey.toUpperCase();
        let m = machineList.find(
          item =>
            item.id === rawMachineKey ||
            item.code === rawMachineKey ||
            String(item.code || '').toUpperCase() === rawMachineUpper,
        );
        if (!m && fallbackCatalogs?.machines?.length) {
          const fallbackMachine = fallbackCatalogs.machines.find(
            fm =>
              fm.id === rawMachineKey ||
              fm.code === rawMachineKey ||
              String(fm.code || '').toUpperCase() === rawMachineUpper,
          );
          if (fallbackMachine) {
            const codeUpper = String(fallbackMachine.code || fallbackMachine.id).trim().toUpperCase();
            m = machineList.find(
              item => item.id === fallbackMachine.id || String(item.code || '').toUpperCase() === codeUpper,
            );
            if (!m) {
              const ptUpper = String(fallbackMachine.processType || '').toUpperCase();
              const tonnageVal = Number(fallbackMachine.tonnage || 0);
              const mappedMachineType =
                ptUpper === 'SHEARING'
                  ? 'SHEARING_MACHINE'
                  : ptUpper === 'SPOT_WELD'
                    ? 'SPOT_WELDER'
                    : ptUpper === 'CO2_WELD'
                      ? 'CO2_WELDER'
                      : ptUpper === 'PAINTING'
                        ? 'PAINT_LINE'
                        : ptUpper === 'ASSEMBLY'
                          ? 'ASSEMBLY_STATION'
                          : ptUpper === 'BENDING' && tonnageVal <= 0
                            ? 'PRESS_BRAKE'
                            : tonnageVal >= 200
                              ? 'HYDRAULIC_PRESS'
                              : 'MECHANICAL_PRESS';
              const rawStatus = String(fallbackMachine.status || 'ACTIVE').toUpperCase();
              const mappedStatus =
                rawStatus === 'MAINTENANCE'
                  ? 'MAINTENANCE'
                  : rawStatus === 'DOWN' || rawStatus === 'BREAKDOWN'
                    ? 'BREAKDOWN'
                    : rawStatus === 'INACTIVE' || rawStatus === 'IDLE'
                      ? 'INACTIVE'
                      : 'ACTIVE';
              m = await tx.machine.create({
                data: {
                  id: fallbackMachine.id,
                  code: codeUpper,
                  name: fallbackMachine.name || codeUpper,
                  machineType: mappedMachineType as any,
                  tonnageCapacity: tonnageVal,
                  hallLocation: fallbackMachine.location || 'سالن تولید',
                  status: mappedStatus as any,
                  active: rawStatus !== 'INACTIVE',
                },
              });
              machineList.push(m);
            }
          }
        }
        if (m) {
          resolvedMachineId = m.id;
          const capKey = `${m.id}::${dbOp.id}`;
          if (!ensuredCapKeys.has(capKey) && typeof (tx as any).machineCapability?.upsert === 'function') {
            ensuredCapKeys.add(capKey);
            await (tx as any).machineCapability.upsert({
              where: {
                machineId_operationId: {
                  machineId: m.id,
                  operationId: dbOp.id,
                },
              },
              update: {},
              create: {
                machineId: m.id,
                operationId: dbOp.id,
                maxTonnage: m.tonnageCapacity ?? null,
                isPreferred: true,
              },
            }).catch(() => {});
          }
        }
      }

      // Optional die FK resolution (from preloaded catalog, syncing missing die if needed)
      let resolvedDieId: string | null = null;
      const rawDieKey = String(step.dieMoldId || step.dieId || '').trim();
      if (rawDieKey) {
        const rawDieUpper = rawDieKey.toUpperCase();
        let d = dieList.find(
          item =>
            item.id === rawDieKey ||
            item.code === rawDieKey ||
            String(item.code || '').toUpperCase() === rawDieUpper,
        );
        if (!d && fallbackCatalogs?.dies?.length) {
          const fallbackDie = fallbackCatalogs.dies.find(
            fd =>
              fd.id === rawDieKey ||
              fd.code === rawDieKey ||
              String(fd.code || '').toUpperCase() === rawDieUpper,
          );
          if (fallbackDie) {
            const dieCodeUpper = String(fallbackDie.code || fallbackDie.id).trim().toUpperCase();
            d = dieList.find(
              item => item.id === fallbackDie.id || String(item.code || '').toUpperCase() === dieCodeUpper,
            );
            if (!d) {
              let diePartId = part.id;
              if (fallbackDie.partId || fallbackDie.partCode) {
                const matchedPart = await tx.part.findFirst({
                  where: {
                    OR: [
                      ...(fallbackDie.partId ? [{ id: fallbackDie.partId }] : []),
                      ...(fallbackDie.partCode ? [{ partNumber: fallbackDie.partCode }] : []),
                    ],
                  },
                });
                if (matchedPart) diePartId = matchedPart.id;
              }
              const diePt = String(fallbackDie.processType || processType || '').toUpperCase();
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
              const rawDieStatus = String(fallbackDie.status || 'READY').toUpperCase();
              const mappedDieStatus =
                rawDieStatus === 'IN_USE' || rawDieStatus === 'ON_MACHINE'
                  ? 'ON_MACHINE'
                  : rawDieStatus === 'UNDER_MAINTENANCE' || rawDieStatus === 'REPAIR' || rawDieStatus === 'MAINTENANCE'
                    ? 'MAINTENANCE'
                    : rawDieStatus === 'CALIBRATION'
                      ? 'CALIBRATION'
                      : rawDieStatus === 'SCRAPPED' || rawDieStatus === 'RETIRED'
                        ? 'RETIRED'
                        : 'READY';
              d = await tx.die.create({
                data: {
                  id: fallbackDie.id,
                  code: dieCodeUpper,
                  name: fallbackDie.name || dieCodeUpper,
                  partId: diePartId,
                  dieType: mappedDieType as any,
                  tonnageRequired: Number(fallbackDie.requiredTonnage) || Number(step.requiredTonnage) || 100,
                  totalStrokeTarget: Number(fallbackDie.strokeLifeTarget) || 250000,
                  currentStrokes: Number(fallbackDie.currentStrokes) || 0,
                  status: mappedDieStatus as any,
                  storageLocation: fallbackDie.location || 'انبار قالب‌ها',
                  active: true,
                },
              });
              dieList.push(d);
            }
          }
        }
        if (d) resolvedDieId = d.id;
      }

      const existingStep = routeStepByNum.get(stepNumber);

      const setupTimeMin = Math.round(Number(step.setupTimeMin ?? 30));
      const standardCycleTimeSec = Math.round(Number(step.standardCycleTimeSec ?? step.cycleTimeSec ?? 45));
      const scrapNormPercent = Number(step.scrapNormPercent ?? 1.5);
      const transferBatchQty = Number(step.transferBatchQty ?? step.batchTransferQty ?? 100);

      // Optional Stage Input/Output Part Transformation (null preserves MO.partId behavior)
      const rawInputPartRef = String(step.inputPartId ?? step.inputPartCode ?? '').trim();
      let resolvedInputPartId: string | null = null;
      if (rawInputPartRef) {
        const inputPartRec = await tx.part.findFirst({
          where: { OR: [{ id: rawInputPartRef }, { partNumber: rawInputPartRef }] },
          select: { id: true },
        });
        if (!inputPartRec) {
          throw new EngineeringMasterDataError(
            `قطعه ورودی مرحله ${stepNumber} («${rawInputPartRef}») در کاتالوگ قطعات یافت نشد.`,
            400,
            'ROUTE_INPUT_PART_NOT_FOUND',
          );
        }
        resolvedInputPartId = inputPartRec.id;
      }

      const rawOutputPartRef = String(step.outputPartId ?? step.outputPartCode ?? '').trim();
      let resolvedOutputPartId: string | null = null;
      if (rawOutputPartRef) {
        const outputPartRec = await tx.part.findFirst({
          where: { OR: [{ id: rawOutputPartRef }, { partNumber: rawOutputPartRef }] },
          select: { id: true },
        });
        if (!outputPartRec) {
          throw new EngineeringMasterDataError(
            `قطعه خروجی مرحله ${stepNumber} («${rawOutputPartRef}») در کاتالوگ قطعات یافت نشد.`,
            400,
            'ROUTE_OUTPUT_PART_NOT_FOUND',
          );
        }
        resolvedOutputPartId = outputPartRec.id;
      }

      let resolvedTransformRatio: number | null = null;
      if (
        step.transformationRatio !== undefined &&
        step.transformationRatio !== null &&
        String(step.transformationRatio).trim() !== ''
      ) {
        const parsedRatio = Number(step.transformationRatio);
        if (!Number.isFinite(parsedRatio) || parsedRatio <= 0) {
          throw new EngineeringMasterDataError(
            `ضریب تبدیل مرحله ${stepNumber} باید عددی مثبت و بزرگ‌تر از صفر باشد.`,
            400,
            'ROUTE_TRANSFORM_RATIO_INVALID',
          );
        }
        resolvedTransformRatio = Math.round(parsedRatio * 1_000_000) / 1_000_000;
      }

      if (existingStep) {
        await tx.routeOperation.update({
          where: { id: existingStep.id },
          data: {
            operationId: dbOp.id,
            stepCode: rawStepCode || dbOp.code,
            stepName: rawStepName,
            machineId: resolvedMachineId,
            dieId: resolvedDieId,
            setupTimeMin,
            standardCycleTimeSec,
            scrapNormPercent,
            transferBatchQty,
            inputPartId: resolvedInputPartId,
            outputPartId: resolvedOutputPartId,
            transformationRatio: resolvedTransformRatio,
          },
        });
      } else {
        const candidateStepId =
          step.id && !String(step.id).startsWith('STEP-TMP') && !currentRouteStepsInDb.some((rs: any) => rs.id === String(step.id))
            ? String(step.id)
            : `ROP-${routeRecord.id}-${stepNumber}-${Date.now().toString(36)}`;
        await tx.routeOperation.create({
          data: {
            id: candidateStepId,
            routeId: routeRecord.id,
            operationId: dbOp.id,
            stepNumber,
            stepCode: rawStepCode || dbOp.code,
            stepName: rawStepName,
            machineId: resolvedMachineId,
            dieId: resolvedDieId,
            setupTimeMin,
            standardCycleTimeSec,
            scrapNormPercent,
            transferBatchQty,
            inputPartId: resolvedInputPartId,
            outputPartId: resolvedOutputPartId,
            transformationRatio: resolvedTransformRatio,
          },
        });
      }
    }

    // Remove obsolete steps that are no longer in the routing.
    // ProductionOperation rows already carry their own snapshot (stepNumber, stepCode, stepName,
    // operationId, standardCycleTimeSec, plannedMachineId, plannedDieId) and routeOperationId is nullable
    // (ON DELETE SET NULL). Preserve missing snapshot fields and detach cleanly so engineering edits
    // never dead-end with 409 Conflict while keeping existing shop-floor history 100% intact.
    for (const oldStep of (Array.isArray(currentRouteStepsInDb) ? currentRouteStepsInDb : [])) {
      if (!keptStepNumbers.includes(Number(oldStep.stepNumber))) {
        const referencingOps = await tx.productionOperation.findMany({
          where: { routeOperationId: oldStep.id },
          select: {
            id: true,
            stepCode: true,
            stepName: true,
            standardCycleTimeSec: true,
            plannedMachineId: true,
            plannedDieId: true,
          },
        });
        if (referencingOps.length > 0) {
          for (const refOp of referencingOps) {
            const patch: Record<string, any> = { routeOperationId: null };
            if (!refOp.stepCode && oldStep.stepCode) patch.stepCode = oldStep.stepCode;
            if (!refOp.stepName && oldStep.stepName) patch.stepName = oldStep.stepName;
            if ((!refOp.standardCycleTimeSec || refOp.standardCycleTimeSec <= 0) && oldStep.standardCycleTimeSec) {
              patch.standardCycleTimeSec = oldStep.standardCycleTimeSec;
            }
            if (!refOp.plannedMachineId && oldStep.machineId) patch.plannedMachineId = oldStep.machineId;
            if (!refOp.plannedDieId && oldStep.dieId) patch.plannedDieId = oldStep.dieId;
            await tx.productionOperation.update({
              where: { id: refOp.id },
              data: patch,
            });
          }
        }
        await tx.routeOperation.delete({
          where: { id: oldStep.id },
        });
      }
    }

    const hydrated = await tx.partRoute.findFirst({
      where: { id: routeRecord.id },
      include: {
        part: true,
        operations: {
          include: {
            operation: true,
            machine: true,
            die: true,
            inputPart: { select: { id: true, partNumber: true, name: true } },
            outputPart: { select: { id: true, partNumber: true, name: true } },
          },
          orderBy: { stepNumber: 'asc' },
        },
      },
    });

    return mapDbPartRouteToRouting(hydrated);
  }, ENGINEERING_TX_OPTIONS);
}

export async function deleteRoutingInDb(
  id: string,
  prismaClient?: PrismaClient
): Promise<{ deletedId: string; partId: string; version: string }> {
  const prisma = prismaClient || getActivePrisma();
  const targetId = String(id || '').trim();
  if (!targetId) {
    throw new EngineeringMasterDataError('شناسه مسیر تولید جهت حذف الزامی است.', 400, 'ROUTING_ID_REQUIRED');
  }

  return prisma.$transaction(async tx => {
    const existing = await tx.partRoute.findFirst({
      where: { id: targetId },
    });
    if (!existing) {
      throw new EngineeringMasterDataError('مسیر تولید مورد نظر در پایگاه داده یافت نشد.', 404, 'ROUTING_NOT_FOUND');
    }

    const moRefCount = await tx.manufacturingOrder.count({
      where: { routeId: existing.id },
    });
    if (moRefCount > 0) {
      throw new EngineeringMasterDataError(
        `این مسیر تولید در ${moRefCount} دستور ساخت (MO) استفاده شده است و قابل حذف نیست.`,
        409,
        'ROUTING_REFERENCED_BY_MO'
      );
    }

    const routeOps = await tx.routeOperation.findMany({
      where: { routeId: existing.id },
      select: { id: true },
    });
    if (routeOps.length > 0) {
      const prodOpCount = await tx.productionOperation.count({
        where: { routeOperationId: { in: routeOps.map((r: any) => r.id) } },
      });
      if (prodOpCount > 0) {
        throw new EngineeringMasterDataError(
          'مراحل این مسیر تولید در عملیات کارگاهی استفاده شده‌اند و قابل حذف نیستند.',
          409,
          'ROUTING_STEP_REFERENCED_BY_PRODUCTION'
        );
      }
    }

    await tx.routeOperation.deleteMany({
      where: { routeId: existing.id },
    });
    await tx.partRoute.delete({
      where: { id: existing.id },
    });

    return {
      deletedId: existing.id,
      partId: existing.partId,
      version: existing.version,
    };
  }, ENGINEERING_TX_OPTIONS);
}

// ============================================================================
// PHASE 1C: ENGINEERING BOM (`boms` + `bom_items`)
// ============================================================================

export function mapDbBomToAdvancedBom(bomRow: any): AdvancedBomDefinition {
  const rawItems = Array.isArray(bomRow.items) ? [...bomRow.items] : [];
  rawItems.sort((a, b) => Number(a.level || 1) - Number(b.level || 1));

  const itemMap = new Map<string, BomComponentItem>();
  const topLevelItems: BomComponentItem[] = [];

  for (const row of rawItems) {
    const compPart = row.componentPart || {};
    const compCode = String(compPart.partNumber || row.componentPartCode || row.componentCode || row.componentPartId);
    const compName = String(compPart.name || row.componentPartName || row.componentName || '');

    const { plainNotes, meta: uomMeta } = decodeBomUomMetaFromNotes(row.notes ? String(row.notes) : null);
    const normalizedUnit = normalizeUomCode(row.unit || 'PCS');
    const resolvedStockUnit = uomMeta?.stockUnit || normalizeUomCode(compPart?.unit?.code || normalizedUnit);
    const computedConv = computeBomToStockConversion({
      consumptionUnit: normalizedUnit,
      stockUnit: resolvedStockUnit,
      packSizeValue: uomMeta?.packSizeValue,
      packSizeUnit: uomMeta?.packSizeUnit,
      explicitFactor: uomMeta?.uomConversionFactor,
    });

    const mappedItem: BomComponentItem = {
      id: String(row.id),
      bomId: String(bomRow.id),
      parentId: row.parentBomItemId ? String(row.parentBomItemId) : undefined,
      level: Number(row.level || 1),
      isSubAssembly: Boolean(row.isSubAssembly),
      componentPartId: String(row.componentPartId),
      componentPartCode: compCode,
      componentPartName: compName,
      componentType: (row.componentType || 'WIP_SUB_PART') as BomComponentType,
      quantityPerAssembly: Number(row.quantityPerAssembly || 0),
      unit: normalizedUnit,
      stockUnit: resolvedStockUnit,
      packSizeValue: uomMeta?.packSizeValue,
      packSizeUnit: uomMeta?.packSizeUnit,
      uomConversionFactor: computedConv.factorToStockUnit,
      consumptionFlowMode:
        uomMeta?.consumptionFlowMode ||
        (row.subMoRequired ? 'INTERMEDIATE_CUT_OPERATION' : 'DIRECT_WITH_UOM_CONVERSION'),
      grossWeightKg: Number(row.grossWeightKg ?? 0),
      netWeightKg: Number(row.netWeightKg ?? 0),
      scrapAllowancePercent: Number(row.scrapAllowancePercent ?? 0),
      joiningProcess: row.joiningProcess ? (String(row.joiningProcess) as JoiningProcessType) : undefined,
      subMoRequired: Boolean(row.subMoRequired),
      subRoutingId: row.subRoutingId ? String(row.subRoutingId) : undefined,
      stageJoinedStepNumber:
        row.stageJoinedStepNumber !== null && row.stageJoinedStepNumber !== undefined
          ? Number(row.stageJoinedStepNumber)
          : undefined,
      supplierSource: row.supplierSource ? (String(row.supplierSource) as any) : undefined,
      notes: plainNotes || undefined,
      children: [],
    };
    itemMap.set(mappedItem.id, mappedItem);
  }

  for (const row of rawItems) {
    const mappedItem = itemMap.get(String(row.id))!;
    const parentId = row.parentBomItemId ? String(row.parentBomItemId) : null;
    if (parentId && itemMap.has(parentId)) {
      const parent = itemMap.get(parentId)!;
      parent.children = parent.children || [];
      parent.children.push(mappedItem);
    } else {
      topLevelItems.push(mappedItem);
    }
  }

  const assemblyPart = bomRow.assemblyPart || {};
  const totalNet = Number(bomRow.totalNetWeightKg ?? 0);
  const totalGross = Number(bomRow.totalGrossWeightKg ?? 0);
  const yieldEff =
    Number(bomRow.yieldEfficiencyPercent ?? 0) > 0
      ? Number(bomRow.yieldEfficiencyPercent)
      : totalGross > 0
        ? Number(((totalNet / totalGross) * 100).toFixed(1))
        : 100;

  return {
    id: String(bomRow.id),
    assemblyPartId: String(bomRow.assemblyPartId),
    assemblyPartCode: String(assemblyPart.partNumber || bomRow.assemblyPartCode || ''),
    assemblyPartName: String(assemblyPart.name || bomRow.assemblyPartName || ''),
    carModel: String(bomRow.carModel || assemblyPart.carModel || 'عمومی'),
    version: String(bomRow.version || 'V1.0'),
    isActive: bomRow.isActive !== undefined ? Boolean(bomRow.isActive) : true,
    effectiveDate: String(bomRow.effectiveDate || '1404/01/01'),
    totalNetWeightKg: totalNet,
    totalGrossWeightKg: totalGross,
    yieldEfficiencyPercent: yieldEff,
    components: topLevelItems,
    notes: bomRow.notes ? String(bomRow.notes) : '',
    approvedBy: String(bomRow.approvedBy || 'واحد مهندسی و برنامه‌ریزی تولید'),
    subMoLinkedCount: topLevelItems.filter(c => c.subMoRequired).length,
  };
}

export async function listBomsFromDb(
  filter?: { partId?: string; partCode?: string; onlyActive?: boolean },
  prismaClient?: PrismaClient
): Promise<AdvancedBomDefinition[]> {
  const prisma = prismaClient || getActivePrisma();
  const rows = await prisma.bom.findMany({
    include: {
      assemblyPart: true,
      items: {
        include: {
          componentPart: {
            include: { unit: true },
          },
        },
        orderBy: [{ level: 'asc' }, { createdAt: 'asc' }],
      },
    },
    orderBy: [{ updatedAt: 'desc' }],
  });

  let mapped = rows.map(mapDbBomToAdvancedBom);
  if (filter?.partId || filter?.partCode) {
    const pid = String(filter.partId || '').trim();
    const pcode = String(filter.partCode || '').trim();
    mapped = mapped.filter(
      b =>
        (pid && (b.assemblyPartId === pid || b.assemblyPartCode === pid)) ||
        (pcode && (b.assemblyPartCode === pcode || b.assemblyPartId === pcode))
    );
  }
  if (filter?.onlyActive) {
    mapped = mapped.filter(b => b.isActive);
  }
  return mapped;
}

export async function getBomForPartFromDb(
  partIdOrCode: string,
  prismaClient?: PrismaClient
): Promise<AdvancedBomDefinition | null> {
  const prisma = prismaClient || getActivePrisma();
  const target = String(partIdOrCode || '').trim();
  if (!target) return null;

  const allBoms = await listBomsFromDb(undefined, prisma);
  const matching = allBoms.filter(
    b =>
      b.id === target ||
      b.assemblyPartId === target ||
      b.assemblyPartCode === target
  );
  if (matching.length === 0) return null;
  return matching.find(b => b.isActive) || matching[0];
}

interface FlatNormalizedBomComponent {
  tempId: string;
  parentTempId: string | null;
  rawInput: Record<string, any>;
  level: number;
}

function validateAndFlattenBomComponents(components: Array<Record<string, any>>): FlatNormalizedBomComponent[] {
  const flattened: FlatNormalizedBomComponent[] = [];

  const visit = (item: Record<string, any>, parentTempId: string | null, level: number) => {
    const label = item.componentPartCode || item.componentCode || item.componentPartName || item.componentName || item.componentPartId || 'UNKNOWN';
    const qty = Number(item.quantityPerAssembly);
    if (!Number.isFinite(qty) || qty <= 0) {
      throw new EngineeringMasterDataError(
        `ضریب مصرف جزء «${label}» باید عدد مثبت باشد.`,
        400,
        'INVALID_BOM_COMPONENT_QUANTITY'
      );
    }

    const gross = item.grossWeightKg !== undefined ? Number(item.grossWeightKg) : 0;
    const net = item.netWeightKg !== undefined ? Number(item.netWeightKg) : 0;
    if (!Number.isFinite(gross) || gross < 0 || !Number.isFinite(net) || net < 0) {
      throw new EngineeringMasterDataError(
        `وزن خالص و ناخالص جزء «${label}» نمی‌تواند منفی باشد.`,
        400,
        'INVALID_BOM_COMPONENT_WEIGHT'
      );
    }
    if (gross > 0 && net > 0 && gross + 1e-6 < net) {
      throw new EngineeringMasterDataError(
        `تناقض وزن BOM برای «${label}»: وزن ناخالص (${gross} kg) نباید کمتر از وزن خالص (${net} kg) باشد.`,
        400,
        'GROSS_WEIGHT_LESS_THAN_NET'
      );
    }

    const scrap = item.scrapAllowancePercent !== undefined ? Number(item.scrapAllowancePercent) : 0;
    if (!Number.isFinite(scrap) || scrap < 0 || scrap > 100) {
      throw new EngineeringMasterDataError(
        `درصد ضایعات جزء «${label}» باید بین ۰ تا ۱۰۰ باشد.`,
        400,
        'INVALID_SCRAP_ALLOWANCE'
      );
    }

    const tempId = String(item.id || `BOM-ITM-${Date.now()}-${flattened.length + 1}`);
    const resolvedParentTempId = parentTempId || (item.parentId ? String(item.parentId) : null);

    flattened.push({
      tempId,
      parentTempId: resolvedParentTempId,
      rawInput: item,
      level: Number(item.level || level),
    });

    const childList = Array.isArray(item.children)
      ? item.children
      : Array.isArray(item.childComponents)
        ? item.childComponents
        : [];
    for (const child of childList) {
      visit(child, tempId, level + 1);
    }
  };

  for (const top of components) {
    visit(top, null, 1);
  }

  return flattened;
}

export async function upsertBomInDb(
  payload: Partial<AdvancedBomDefinition> & { components?: Array<Record<string, any>> },
  existingId?: string,
  fallbackParts?: Part[],
  prismaClient?: PrismaClient
): Promise<AdvancedBomDefinition> {
  const prisma = prismaClient || getActivePrisma();
  const rawComponents = Array.isArray(payload.components) ? payload.components : [];

  if (!payload.assemblyPartId && !payload.assemblyPartCode) {
    throw new EngineeringMasterDataError(
      'شناسه یا کد قطعه اصلی (assemblyPartId / assemblyPartCode) برای ثبت BOM الزامی است.',
      400,
      'BOM_ASSEMBLY_PART_REQUIRED'
    );
  }

  const flattened = rawComponents.length > 0 ? validateAndFlattenBomComponents(rawComponents) : [];

  return prisma.$transaction(async tx => {
    const assemblyPart = await resolveOrSyncPartInTx(
      tx,
      {
        partId: payload.assemblyPartId,
        partCode: payload.assemblyPartCode,
        partName: payload.assemblyPartName,
        carModel: payload.carModel,
      },
      fallbackParts
    );

    // Resolve and validate all component parts in PostgreSQL `parts`
    const resolvedComponentParts = new Map<string, any>();
    for (const flat of flattened) {
      const c = flat.rawInput;
      const compPart = await resolveOrSyncPartInTx(
        tx,
        {
          partId: c.componentPartId,
          partCode: c.componentPartCode || c.componentCode,
          partName: c.componentPartName || c.componentName,
          unit: c.unit,
        },
        fallbackParts
      );

      if (compPart.id === assemblyPart.id) {
        throw new EngineeringMasterDataError(
          `قطعه اصلی (${assemblyPart.partNumber}) نمی‌تواند به عنوان زیرمجموعه خودش در BOM ثبت شود.`,
          400,
          'BOM_SELF_REFERENCE_CYCLE'
        );
      }

      resolvedComponentParts.set(flat.tempId, compPart);
    }

    const version = String(payload.version || 'V1.0').trim() || 'V1.0';
    const isActive = payload.isActive !== undefined ? Boolean(payload.isActive) : true;
    const targetBomId = existingId || (payload.id ? String(payload.id).trim() : undefined);

    let existingBom = targetBomId
      ? await tx.bom.findFirst({ where: { id: targetBomId } })
      : null;

    const existingByPartVersion = await tx.bom.findFirst({
      where: {
        assemblyPartId: assemblyPart.id,
        version,
      },
    });

    if (existingBom && existingByPartVersion && existingBom.id !== existingByPartVersion.id) {
      throw new EngineeringMasterDataError(
        `برای قطعه "${assemblyPart.partNumber}" ساختار BOM دیگری با نسخه "${version}" از قبل ثبت شده است.`,
        409,
        'DUPLICATE_BOM_VERSION'
      );
    }

    if (!existingBom && existingByPartVersion) {
      existingBom = existingByPartVersion;
    }

    // Compute weights from level-1 components
    const topLevelItems = flattened.filter(f => f.level === 1);
    const computedNetWeight = Number(
      topLevelItems
        .reduce((sum, f) => sum + Number(f.rawInput.netWeightKg || 0), 0)
        .toFixed(4)
    );
    const computedGrossWeight = Number(
      topLevelItems
        .reduce((sum, f) => sum + Number(f.rawInput.grossWeightKg || 0), 0)
        .toFixed(4)
    );

    const totalNetWeightKg =
      payload.totalNetWeightKg !== undefined && Number(payload.totalNetWeightKg) > 0
        ? Number(payload.totalNetWeightKg)
        : computedNetWeight;
    const totalGrossWeightKg =
      payload.totalGrossWeightKg !== undefined && Number(payload.totalGrossWeightKg) > 0
        ? Number(payload.totalGrossWeightKg)
        : computedGrossWeight;
    const yieldEfficiencyPercent =
      totalGrossWeightKg > 0
        ? Number(((totalNetWeightKg / totalGrossWeightKg) * 100).toFixed(1))
        : Number(payload.yieldEfficiencyPercent || 100);

    const bomHeader = existingBom
      ? await tx.bom.update({
          where: { id: existingBom.id },
          data: {
            assemblyPartId: assemblyPart.id,
            version,
            isActive,
            carModel: payload.carModel || assemblyPart.carModel || existingBom.carModel || null,
            effectiveDate: payload.effectiveDate || existingBom.effectiveDate || '1404/01/01',
            totalNetWeightKg,
            totalGrossWeightKg,
            yieldEfficiencyPercent,
            notes: payload.notes ?? existingBom.notes ?? null,
            approvedBy: payload.approvedBy || existingBom.approvedBy || 'واحد مهندسی و برنامه‌ریزی تولید',
          },
        })
      : await tx.bom.create({
          data: {
            id: targetBomId || `BOM-${assemblyPart.partNumber}-${Date.now()}`,
            assemblyPartId: assemblyPart.id,
            version,
            isActive,
            carModel: payload.carModel || assemblyPart.carModel || null,
            effectiveDate: payload.effectiveDate || '1404/01/01',
            totalNetWeightKg,
            totalGrossWeightKg,
            yieldEfficiencyPercent,
            notes: payload.notes ?? null,
            approvedBy: payload.approvedBy || 'واحد مهندسی و برنامه‌ریزی تولید',
          },
        });

    // Replace BOM component lines atomically inside the transaction
    await tx.bomItem.deleteMany({
      where: { bomId: bomHeader.id },
    });

    const createdItemIdsByTempId = new Map<string, string>();

    for (const flat of flattened) {
      const c = flat.rawInput;
      const compPart = resolvedComponentParts.get(flat.tempId)!;
      const parentBomItemId = flat.parentTempId ? createdItemIdsByTempId.get(flat.parentTempId) || null : null;
      const rawItemId = c.id ? String(c.id).trim() : '';
      const itemId =
        rawItemId && !rawItemId.startsWith('TMP-')
          ? rawItemId.startsWith(bomHeader.id)
            ? rawItemId
            : `${bomHeader.id}-${rawItemId}`
          : `BITM-${bomHeader.id}-${createdItemIdsByTempId.size + 1}`;

      const normalizedCompUnit = normalizeUomCode(c.unit || 'PCS');
      const normalizedStockUnit = normalizeUomCode(c.stockUnit || normalizedCompUnit);
      const encodedNotes = encodeBomUomMetaIntoNotes(c.notes ? String(c.notes) : null, {
        stockUnit: normalizedStockUnit,
        packSizeValue:
          c.packSizeValue !== undefined && Number(c.packSizeValue) > 0 ? Number(c.packSizeValue) : undefined,
        packSizeUnit: c.packSizeUnit ? normalizeUomCode(c.packSizeUnit) : undefined,
        uomConversionFactor:
          c.uomConversionFactor !== undefined && Number(c.uomConversionFactor) > 0
            ? Number(c.uomConversionFactor)
            : computeBomToStockConversion({
                consumptionUnit: normalizedCompUnit,
                stockUnit: normalizedStockUnit,
                packSizeValue: c.packSizeValue,
                packSizeUnit: c.packSizeUnit,
              }).factorToStockUnit,
        consumptionFlowMode:
          c.consumptionFlowMode === 'INTERMEDIATE_CUT_OPERATION'
            ? 'INTERMEDIATE_CUT_OPERATION'
            : 'DIRECT_WITH_UOM_CONVERSION',
      });

      const createdItem = await tx.bomItem.create({
        data: {
          id: itemId,
          bomId: bomHeader.id,
          parentBomItemId,
          componentPartId: compPart.id,
          componentType: String(c.componentType || 'WIP_SUB_PART'),
          quantityPerAssembly: Number(c.quantityPerAssembly),
          unit: normalizedCompUnit,
          grossWeightKg: Number(c.grossWeightKg ?? 0),
          netWeightKg: Number(c.netWeightKg ?? 0),
          scrapAllowancePercent: Number(c.scrapAllowancePercent ?? 0),
          joiningProcess: c.joiningProcess ? String(c.joiningProcess) : null,
          subMoRequired: Boolean(c.subMoRequired),
          subRoutingId: c.subRoutingId ? String(c.subRoutingId) : null,
          stageJoinedStepNumber:
            c.stageJoinedStepNumber !== undefined && c.stageJoinedStepNumber !== null
              ? Number(c.stageJoinedStepNumber)
              : null,
          supplierSource: c.supplierSource ? String(c.supplierSource) : null,
          level: flat.level,
          isSubAssembly: Boolean(c.isSubAssembly),
          notes: encodedNotes,
        },
      });

      createdItemIdsByTempId.set(flat.tempId, createdItem.id);
    }

    const hydrated = await tx.bom.findFirst({
      where: { id: bomHeader.id },
      include: {
        assemblyPart: true,
        items: {
          include: {
            componentPart: {
              include: { unit: true },
            },
          },
          orderBy: [{ level: 'asc' }, { createdAt: 'asc' }],
        },
      },
    });

    return mapDbBomToAdvancedBom(hydrated);
  }, ENGINEERING_TX_OPTIONS);
}

export async function deleteBomInDb(
  id: string,
  prismaClient?: PrismaClient
): Promise<{ deletedId: string; assemblyPartId: string; version: string }> {
  const prisma = prismaClient || getActivePrisma();
  const targetId = String(id || '').trim();
  if (!targetId) {
    throw new EngineeringMasterDataError('شناسه BOM جهت حذف الزامی است.', 400, 'BOM_ID_REQUIRED');
  }

  return prisma.$transaction(async tx => {
    const existing = await tx.bom.findFirst({
      where: { id: targetId },
    });
    if (!existing) {
      throw new EngineeringMasterDataError('ساختار BOM مورد نظر در پایگاه داده یافت نشد.', 404, 'BOM_NOT_FOUND');
    }

    await tx.bomItem.deleteMany({
      where: { bomId: existing.id },
    });
    await tx.bom.delete({
      where: { id: existing.id },
    });

    return {
      deletedId: existing.id,
      assemblyPartId: existing.assemblyPartId,
      version: existing.version,
    };
  }, ENGINEERING_TX_OPTIONS);
}

// ============================================================================
// PHASE 2E: PRE-MO INSPECTION & WIP / INVENTORY PREFLIGHT (`GET /api/wip/mo-preflight`)
// ============================================================================

export interface PreflightWipStageBuffer {
  stepNumber: number;
  operationName: string;
  workstation: string;
  availableWipQty: number;
  inProcessQty: number;
  status: 'SUFFICIENT' | 'PARTIAL' | 'SHORTAGE';
}

export interface PreflightComponentEvaluation {
  componentId: string;
  componentPartId: string;
  componentCode: string;
  componentName: string;
  componentType: BomComponentType;
  joiningProcess?: JoiningProcessType;
  stageJoinedStepNumber?: number;
  requiredPerUnit: number;
  unit: string;
  scrapAllowancePercent: number;
  baseRequiredQty: number;
  totalRequiredQty: number;
  availableWarehouseQty: number;
  reservedWarehouseQty: number;
  blockedOrQuarantinedQty: number;
  availableWipQty: number;
  totalAvailableQty: number;
  shortageQty: number;
  coveragePercent: number;
  subMoRequired: boolean;
  proposedSubMoQty: number;
  hasActiveRouting: boolean;
  activeRoutingId?: string;
  stages: PreflightWipStageBuffer[];
}

export interface PreMoPreflightResponse {
  partId: string;
  partCode: string;
  partName: string;
  carModel: string;
  targetQuantity: number;
  hasBom: boolean;
  bomStatus: 'ACTIVE_BOM' | 'MISSING_BOM';
  bomId: string | null;
  bomVersion: string | null;
  hasActiveRouting: boolean;
  routingId: string | null;
  routingVersion: string | null;
  components: PreflightComponentEvaluation[];
  summary: {
    totalComponentsCount: number;
    subAssemblyComponentsCount: number;
    componentsWithShortageCount: number;
    subMoRequiredCount: number;
    allMaterialsReady: boolean;
    totalBlockedOrQuarantinedQty: number;
    totalReservedQty: number;
  };
  warnings: string[];
  evaluatedAt: string;
}

export async function evaluatePreMoPreflightFromDb(
  input: {
    partId?: string;
    partCode?: string;
    targetQuantity: number;
    subMoOverrides?: Record<string, number>;
  },
  fallbackParts?: Part[],
  prismaClient?: PrismaClient
): Promise<PreMoPreflightResponse> {
  const prisma = prismaClient || getActivePrisma();
  const rawPartId = String(input.partId || '').trim();
  const rawPartCode = String(input.partCode || '').trim();

  if (!rawPartId && !rawPartCode) {
    throw new EngineeringMasterDataError(
      'شناسه یا کد قطعه (partId / partCode) برای بررسی پیش‌نیاز دستور ساخت الزامی است.',
      400,
      'PREFLIGHT_PART_REQUIRED'
    );
  }

  const targetQuantity = Number(input.targetQuantity);
  if (!Number.isFinite(targetQuantity) || targetQuantity <= 0) {
    throw new EngineeringMasterDataError(
      'تعداد هدف دستور ساخت (targetQuantity) باید عددی معتبر و بزرگتر از صفر باشد.',
      400,
      'PREFLIGHT_INVALID_QUANTITY'
    );
  }

  // 1. Resolve target Part in PostgreSQL
  const orClauses: any[] = [];
  if (rawPartId) orClauses.push({ id: rawPartId }, { partNumber: rawPartId });
  if (rawPartCode && rawPartCode !== rawPartId) orClauses.push({ partNumber: rawPartCode }, { id: rawPartCode });

  let part = await prisma.part.findFirst({
    where: { OR: orClauses },
  });

  if (!part && Array.isArray(fallbackParts) && fallbackParts.length > 0) {
    const matched = fallbackParts.find(
      p =>
        (rawPartId && (p.id === rawPartId || p.code === rawPartId)) ||
        (rawPartCode && (p.code === rawPartCode || p.id === rawPartCode))
    );
    if (matched) {
      part = {
        id: matched.id,
        partNumber: matched.code,
        name: matched.name,
        carModel: matched.carModel || 'عمومی',
      } as any;
    }
  }

  if (!part) {
    throw new EngineeringMasterDataError(
      `قطعه مورد نظر (${rawPartCode || rawPartId}) در پایگاه داده یافت نشد.`,
      404,
      'PREFLIGHT_PART_NOT_FOUND'
    );
  }

  // 2. Look up authoritative BOM from PostgreSQL (`boms` + `bom_items`)
  // Strictly NO fallback to BOM-ECU-ANTI-THEFT or any other unrelated product!
  const bom =
    (await getBomForPartFromDb(part.id, prisma)) ||
    (part.partNumber ? await getBomForPartFromDb(part.partNumber, prisma) : null);

  // 3. Look up authoritative Routing for the parent part from PostgreSQL (`part_routes`)
  const parentRoutings = await listRoutingsFromDb(
    { partId: part.id, partCode: part.partNumber },
    prisma
  );
  const activeParentRouting = parentRoutings.find(r => r.isActive) || parentRoutings[0] || null;

  const warnings: string[] = [];

  if (!bom || !Array.isArray(bom.components) || bom.components.length === 0) {
    warnings.push(
      `برای قطعه «${part.name}» (${part.partNumber}) هیچ ساختار درخت محصول (BOM) در پایگاه داده ثبت نشده است. لطفاً ابتدا BOM قطعه را ثبت نمایید.`
    );
    return {
      partId: String(part.id),
      partCode: String(part.partNumber),
      partName: String(part.name),
      carModel: String(part.carModel || 'عمومی'),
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
  }

  if (!activeParentRouting) {
    warnings.push(
      `برای قطعه اصلی «${part.name}» (${part.partNumber}) مسیر تولید فعالی (Routing) در پایگاه داده ثبت نشده است.`
    );
  }

  // 4. Evaluate each actual BOM component against real StockBalances and real ProductionOperations
  const evaluatedComponents: PreflightComponentEvaluation[] = [];
  let totalBlockedOrQuarantinedQty = 0;
  let totalReservedQty = 0;

  for (const comp of bom.components) {
    const requiredPerUnit = Number(comp.quantityPerAssembly || 0);
    const scrapAllowancePercent = Number(comp.scrapAllowancePercent || 0);
    const compUnitCode = normalizeUomCode(comp.unit || 'PCS');
    const isDiscrete = isDiscreteCountUnit(compUnitCode);

    const rawBaseReq = targetQuantity * requiredPerUnit;
    const baseRequiredQty = isDiscrete
      ? roundQuantityByUom(rawBaseReq, compUnitCode)
      : Number(rawBaseReq.toFixed(3));
    const totalRequiredQty = baseRequiredQty;

    // Query real StockBalance rows for this component part from PostgreSQL
    const stockBalances = await prisma.stockBalance.findMany({
      where: {
        partId: comp.componentPartId,
      },
      include: {
        warehouse: true,
      },
    });

    let availableWarehouseQty = 0;
    let reservedWarehouseQty = 0;
    let blockedOrQuarantinedQty = 0;
    let wipWarehouseQty = 0;

    for (const sb of stockBalances) {
      const onHand = Math.max(0, Number(sb.quantityOnHand ?? 0));
      const reserved = Math.max(0, Number(sb.quantityReserved ?? 0));
      const avail = Math.max(
        0,
        sb.quantityAvailable !== undefined && sb.quantityAvailable !== null
          ? Number(sb.quantityAvailable)
          : onHand - reserved
      );
      const qStatus = String(sb.qualityStatus || 'AVAILABLE').toUpperCase();
      const whType = String((sb as any).warehouse?.type || '').toUpperCase();

      reservedWarehouseQty += reserved;

      if (qStatus !== 'AVAILABLE') {
        blockedOrQuarantinedQty += onHand;
      } else if (whType === 'WIP') {
        wipWarehouseQty += avail;
      } else {
        availableWarehouseQty += avail;
      }
    }

    // Query component's own Routing (`part_routes` + `route_operations`)
    const compRoutings = await listRoutingsFromDb(
      { partId: comp.componentPartId, partCode: comp.componentPartCode },
      prisma
    );
    const activeCompRouting =
      (comp.subRoutingId ? compRoutings.find(r => r.id === comp.subRoutingId) : undefined) ||
      compRoutings.find(r => r.isActive) ||
      compRoutings[0] ||
      null;

    // Query real active ManufacturingOrders and ProductionOperations for this component in PostgreSQL
    const activeMos = await prisma.manufacturingOrder.findMany({
      where: {
        partId: comp.componentPartId,
        status: { in: ['RELEASED', 'IN_PROGRESS'] as any },
      },
      include: {
        operations: {
          include: {
            routeOperation: true,
            operation: true,
          },
          orderBy: { sequence: 'asc' },
        },
      },
    });

    const stageWipByStepNumber = new Map<
      number,
      { stepNumber: number; operationName: string; workstation: string; availableWipQty: number; inProcessQty: number }
    >();

    if (activeCompRouting && Array.isArray(activeCompRouting.operations)) {
      for (const roStep of activeCompRouting.operations) {
        stageWipByStepNumber.set(Number(roStep.stepNumber), {
          stepNumber: Number(roStep.stepNumber),
          operationName: roStep.stepName,
          workstation: (roStep as any).workstation || roStep.machineName || 'ایستگاه تولید',
          availableWipQty: 0,
          inProcessQty: 0,
        });
      }
    }

    let shopFloorAvailableWipQty = 0;

    for (const mo of activeMos) {
      const moOps = Array.isArray(mo.operations) ? [...mo.operations] : [];
      moOps.sort((a: any, b: any) => Number(a.sequence) - Number(b.sequence));

      for (let i = 0; i < moOps.length; i++) {
        const pop: any = moOps[i];
        const nextPop: any = i + 1 < moOps.length ? moOps[i + 1] : null;
        const stepNum = Number(pop.routeOperation?.stepNumber ?? pop.sequence ?? (i + 1) * 10);
        const opName = String(pop.routeOperation?.stepName || pop.operation?.name || `مرحله ${stepNum}`);
        const completed = Math.max(0, Number(pop.completedQty ?? pop.goodQty ?? 0));
        const nextInput = nextPop
          ? Math.max(0, Number(nextPop.completedQty ?? nextPop.goodQty ?? 0) + Number(nextPop.scrappedQty ?? nextPop.scrapQty ?? 0))
          : 0;
        const bufferedAtStep = nextPop ? Math.max(0, completed - nextInput) : completed;
        const inProc =
          String(pop.status) === 'IN_PROGRESS'
            ? Math.max(
                0,
                Number(pop.inputQty ?? (mo as any).quantityPlanned ?? (mo as any).plannedQty ?? 0) -
                  completed -
                  Number(pop.scrappedQty ?? pop.scrapQty ?? 0)
              )
            : 0;

        const existingStage = stageWipByStepNumber.get(stepNum) || {
          stepNumber: stepNum,
          operationName: opName,
          workstation: String(pop.operation?.stationType || 'ایستگاه کارگاهی'),
          availableWipQty: 0,
          inProcessQty: 0,
        };
        existingStage.availableWipQty += bufferedAtStep;
        existingStage.inProcessQty += inProc;
        stageWipByStepNumber.set(stepNum, existingStage);

        if (!nextPop) {
          shopFloorAvailableWipQty += bufferedAtStep;
        }
      }
    }

    const availableWipQty = Number((wipWarehouseQty + shopFloorAvailableWipQty).toFixed(3));
    availableWarehouseQty = Number(availableWarehouseQty.toFixed(3));
    reservedWarehouseQty = Number(reservedWarehouseQty.toFixed(3));
    blockedOrQuarantinedQty = Number(blockedOrQuarantinedQty.toFixed(3));

    totalBlockedOrQuarantinedQty += blockedOrQuarantinedQty;
    totalReservedQty += reservedWarehouseQty;

    const stages: PreflightWipStageBuffer[] = Array.from(stageWipByStepNumber.values())
      .sort((a, b) => a.stepNumber - b.stepNumber)
      .map(st => ({
        ...st,
        status:
          st.availableWipQty >= totalRequiredQty
            ? 'SUFFICIENT'
            : st.availableWipQty > 0 || st.inProcessQty > 0
              ? 'PARTIAL'
              : 'SHORTAGE',
      }));

    const totalAvailableQty = Number((availableWarehouseQty + availableWipQty).toFixed(3));
    const rawShortage = Math.max(0, Number((totalRequiredQty - totalAvailableQty).toFixed(3)));

    const overrideSubMoRaw =
      input.subMoOverrides &&
      (input.subMoOverrides[comp.id] !== undefined
        ? input.subMoOverrides[comp.id]
        : input.subMoOverrides[comp.componentPartId] !== undefined
          ? input.subMoOverrides[comp.componentPartId]
          : input.subMoOverrides[comp.componentPartCode]);

    if (overrideSubMoRaw !== undefined) {
      const parsedOverride = Number(overrideSubMoRaw);
      if (!Number.isFinite(parsedOverride) || parsedOverride < 0) {
        throw new EngineeringMasterDataError(
          `تعداد دستور ساخت فرعی (Sub-MO) برای قطعه "${comp.componentPartName}" باید عددی معتبر و غیرمنفی باشد.`,
          400,
          'INVALID_SUB_MO_QUANTITY'
        );
      }
    }

    const isSubMoCandidate = Boolean(comp.subMoRequired || comp.componentType === 'WIP_SUB_PART');
    const proposedSubMoQty =
      overrideSubMoRaw !== undefined
        ? Number(overrideSubMoRaw)
        : isSubMoCandidate
          ? rawShortage
          : 0;

    const effectiveCoverageTotal = totalAvailableQty + (overrideSubMoRaw !== undefined ? Number(overrideSubMoRaw) : 0);
    const shortageQty =
      overrideSubMoRaw !== undefined
        ? Math.max(0, Number((totalRequiredQty - effectiveCoverageTotal).toFixed(3)))
        : rawShortage;

    const coveragePercent =
      totalRequiredQty > 0
        ? Math.min(100, Math.round((totalAvailableQty / totalRequiredQty) * 100))
        : 100;

    if (blockedOrQuarantinedQty > 0 && rawShortage > 0) {
      warnings.push(
        `قطعه «${comp.componentPartName}» (${comp.componentPartCode}) دارای ${blockedOrQuarantinedQty} ${comp.unit} موجودی در قرنطینه/مسدود کیفی است که در موجودی قابل مصرف لحاظ نشده است.`
      );
    }

    if (isSubMoCandidate && !activeCompRouting) {
      warnings.push(
        `زیرمجموعه تولیدی «${comp.componentPartName}» (${comp.componentPartCode}) نیازمند دستور ساخت فرعی (Sub-MO) است اما مسیر تولید فعالی برای آن در پایگاه داده یافت نشد.`
      );
    }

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
      availableWarehouseQty,
      reservedWarehouseQty,
      blockedOrQuarantinedQty,
      availableWipQty,
      totalAvailableQty,
      shortageQty,
      coveragePercent,
      subMoRequired: isSubMoCandidate,
      proposedSubMoQty,
      hasActiveRouting: Boolean(activeCompRouting),
      activeRoutingId: activeCompRouting?.id,
      stages,
    });
  }

  const componentsWithShortageCount = evaluatedComponents.filter(c => c.shortageQty > 0).length;
  const subMoRequiredCount = evaluatedComponents.filter(c => c.subMoRequired && c.shortageQty > 0).length;
  const subAssemblyComponentsCount = evaluatedComponents.filter(c => c.subMoRequired).length;

  return {
    partId: String(part.id),
    partCode: String(part.partNumber),
    partName: String(part.name),
    carModel: String(part.carModel || bom.carModel || 'عمومی'),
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
}
