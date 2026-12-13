import type { Part } from '../types/inventory';
import type { AdvancedBomDefinition } from '../types/bomAndParallelFlow';
import { roundQuantityByUom } from '../utils/uomConversion';

export interface BomComponentDemandCalculation {
  requiredQuantity: number;
  requiredWeightKg: number;
  perAssemblyGrossWeightKg: number;
  perAssemblyNetWeightKg: number;
  hasValidWeight: boolean;
  warnings: string[];
  isLegacySinglePieceWeight?: boolean;
}

export interface BomContractValidationIssue {
  bomId: string;
  assemblyPartCode: string;
  componentId?: string;
  componentPartCode?: string;
  severity: 'ERROR' | 'WARNING';
  code:
    | 'INVALID_QUANTITY_PER_ASSEMBLY'
    | 'NEGATIVE_WEIGHT'
    | 'GROSS_LESS_THAN_NET'
    | 'INVALID_SCRAP_ALLOWANCE'
    | 'LEGACY_SINGLE_PIECE_WEIGHT_ANOMALY'
    | 'MISSING_WEIGHT_FOR_WEIGHT_COMPONENT';
  message: string;
}

/**
 * Non-mutating validation of an Advanced BOM against the KPIMS per-assembly weight contract.
 * Detects gross < net, negative values, invalid scrap norms, missing weights, and legacy records
 * where a single-piece catalog weight was entered instead of the per-assembly component total.
 */
export function validateBomContract(
  bom: AdvancedBomDefinition,
  parts: Part[] = []
): BomContractValidationIssue[] {
  const issues: BomContractValidationIssue[] = [];
  for (const cmp of bom.components || []) {
    const cmpPart = parts.find(
      p => p.id === cmp.componentPartId || p.code === cmp.componentPartCode
    );
    const qty = Number(cmp.quantityPerAssembly);
    if (!Number.isFinite(qty) || qty <= 0) {
      issues.push({
        bomId: bom.id,
        assemblyPartCode: bom.assemblyPartCode,
        componentId: cmp.id,
        componentPartCode: cmp.componentPartCode,
        severity: 'ERROR',
        code: 'INVALID_QUANTITY_PER_ASSEMBLY',
        message: `ضریب مصرف (quantityPerAssembly) جزء «${cmp.componentPartCode}» در BOM «${bom.assemblyPartCode}» نامعتبر است.`,
      });
    }

    const gross = Number(cmp.grossWeightKg ?? 0);
    const net = Number(cmp.netWeightKg ?? 0);
    if (!Number.isFinite(gross) || gross < 0 || !Number.isFinite(net) || net < 0) {
      issues.push({
        bomId: bom.id,
        assemblyPartCode: bom.assemblyPartCode,
        componentId: cmp.id,
        componentPartCode: cmp.componentPartCode,
        severity: 'ERROR',
        code: 'NEGATIVE_WEIGHT',
        message: `وزن ناخالص یا خالص جزء «${cmp.componentPartCode}» در BOM «${bom.assemblyPartCode}» منفی یا نامعتبر است.`,
      });
    } else if (gross > 0 && net > 0 && gross + 1e-6 < net) {
      issues.push({
        bomId: bom.id,
        assemblyPartCode: bom.assemblyPartCode,
        componentId: cmp.id,
        componentPartCode: cmp.componentPartCode,
        severity: 'ERROR',
        code: 'GROSS_LESS_THAN_NET',
        message: `وزن ناخالص (${gross} kg) جزء «${cmp.componentPartCode}» کمتر از وزن خالص (${net} kg) است.`,
      });
    }

    const scrap = Number(cmp.scrapAllowancePercent ?? 0);
    if (!Number.isFinite(scrap) || scrap < 0 || scrap >= 100) {
      issues.push({
        bomId: bom.id,
        assemblyPartCode: bom.assemblyPartCode,
        componentId: cmp.id,
        componentPartCode: cmp.componentPartCode,
        severity: 'ERROR',
        code: 'INVALID_SCRAP_ALLOWANCE',
        message: `درصد ضایعات (${cmp.scrapAllowancePercent}) جزء «${cmp.componentPartCode}» باید بین ۰ تا کمتر از ۱۰۰ باشد.`,
      });
    }

    const calc = calculateBomComponentDemand(cmp, 1, cmpPart);
    if (calc.isLegacySinglePieceWeight) {
      issues.push({
        bomId: bom.id,
        assemblyPartCode: bom.assemblyPartCode,
        componentId: cmp.id,
        componentPartCode: cmp.componentPartCode,
        severity: 'WARNING',
        code: 'LEGACY_SINGLE_PIECE_WEIGHT_ANOMALY',
        message: `رکورد BOM قدیمی برای جزء «${cmp.componentPartCode}» (ضریب ${qty}): وزن ثبت‌شده برابر وزن واحد کاتالوگ است و به عنوان جمع هر مجموعه (per-assembly) ثبت نشده است.`,
      });
    }

    const isNonMassRawMaterial =
      cmpPart?.category === 'RAW_MATERIAL' && cmpPart.unit !== 'KG' && cmp.unit !== 'KG';
    const isWeightBased =
      cmp.unit === 'KG' ||
      (cmp.componentType === 'RAW_SHEET' && !isNonMassRawMaterial) ||
      (cmpPart?.category === 'RAW_MATERIAL' && cmpPart.unit === 'KG');
    if (isWeightBased && !calc.hasValidWeight) {
      issues.push({
        bomId: bom.id,
        assemblyPartCode: bom.assemblyPartCode,
        componentId: cmp.id,
        componentPartCode: cmp.componentPartCode,
        severity: 'WARNING',
        code: 'MISSING_WEIGHT_FOR_WEIGHT_COMPONENT',
        message: `وزن مهندسی معتبر برای جزء وزنی «${cmp.componentPartCode}» در BOM «${bom.assemblyPartCode}» تعریف نشده است (وزن جعلی جایگزین نمی‌شود).`,
      });
    }
  }
  return issues;
}

/**
 * Evidence-Based BOM Component Quantity & Weight Calculation:
 * 1. Explicit `grossWeightKg` on KPIMS BOM component rows represents the total gross weight required
 *    per 1 finished assembly (e.g., 0.95 kg for main sheet, 0.45 kg for complement sheet,
 *    0.09 kg for 15 M6 weld nuts, 0.016 kg for 2 M6x20 weld bolts). It already includes blanking
 *    scrap and must NOT be multiplied again by `quantityPerAssembly` or `scrapAllowancePercent`
 *    (unless a legacy record stored single-piece catalog `weightPerUnitKg` on a multi-piece line,
 *    in which case a warning is emitted without mutating persisted BOM data).
 * 2. When `grossWeightKg` is absent/zero, per-assembly net weight is derived from `netWeightKg`
 *    (or `quantityPerAssembly * catalogPart.weightPerUnitKg`), and gross weight is derived using
 *    the engineering material-loss proportion formula: `gross = net / (1 - scrapAllowancePercent / 100)`.
 * 3. When all weight sources are zero or invalid, weight resolves to `0` (never a fabricated default).
 */
export function calculateBomComponentDemand(
  cmp: {
    quantityPerAssembly?: number;
    unit?: string;
    componentType?: string;
    grossWeightKg?: number;
    netWeightKg?: number;
    scrapAllowancePercent?: number;
  },
  assemblyQty: number,
  catalogPart?: Part
): BomComponentDemandCalculation {
  const warnings: string[] = [];
  const safeAssemblyQty =
    typeof assemblyQty === 'number' && Number.isFinite(assemblyQty) && assemblyQty > 0
      ? assemblyQty
      : 0;
  const rawQtyPerAssembly = Number(cmp.quantityPerAssembly);
  const qtyPerAssembly =
    Number.isFinite(rawQtyPerAssembly) && rawQtyPerAssembly > 0 ? rawQtyPerAssembly : 0;

  if (safeAssemblyQty <= 0 || qtyPerAssembly <= 0) {
    return {
      requiredQuantity: 0,
      requiredWeightKg: 0,
      perAssemblyGrossWeightKg: 0,
      perAssemblyNetWeightKg: 0,
      hasValidWeight: false,
      warnings,
    };
  }

  const componentPieceOrUnitQty = roundQuantityByUom(
    safeAssemblyQty * qtyPerAssembly,
    cmp.unit || catalogPart?.unit || 'PCS'
  );

  const explicitGross =
    typeof cmp.grossWeightKg === 'number' &&
    Number.isFinite(cmp.grossWeightKg) &&
    cmp.grossWeightKg > 0
      ? cmp.grossWeightKg
      : 0;
  const explicitNet =
    typeof cmp.netWeightKg === 'number' &&
    Number.isFinite(cmp.netWeightKg) &&
    cmp.netWeightKg > 0
      ? cmp.netWeightKg
      : 0;
  const catalogUnitWeight =
    typeof catalogPart?.weightPerUnitKg === 'number' &&
    Number.isFinite(catalogPart.weightPerUnitKg) &&
    catalogPart.weightPerUnitKg > 0
      ? catalogPart.weightPerUnitKg
      : 0;

  if (explicitGross > 0 && explicitNet > 0 && explicitGross + 1e-6 < explicitNet) {
    warnings.push(
      `تناقض وزن BOM: وزن ناخالص (${explicitGross} kg) کمتر از وزن خالص (${explicitNet} kg) است.`
    );
  }

  const rawScrapPct =
    typeof cmp.scrapAllowancePercent === 'number' &&
    Number.isFinite(cmp.scrapAllowancePercent)
      ? cmp.scrapAllowancePercent
      : 0;
  const validScrapRatio = rawScrapPct > 0 && rawScrapPct < 100 ? rawScrapPct / 100 : 0;

  let isLegacySinglePieceWeight = false;
  let perAssemblyNetWeightKg = 0;
  if (explicitNet > 0) {
    const isSinglePieceCatalogNet =
      qtyPerAssembly > 1 &&
      catalogUnitWeight > 0 &&
      Math.abs(explicitNet - catalogUnitWeight) <= 1e-6 &&
      Math.abs(explicitNet - qtyPerAssembly * catalogUnitWeight) > 1e-6;
    if (isSinglePieceCatalogNet) {
      isLegacySinglePieceWeight = true;
      warnings.push(
        `وزن خالص ثبت‌شده (${explicitNet} kg) برابر وزن تک‌عددی کاتالوگ روی ضریب مصرف ${qtyPerAssembly} است.`
      );
    }
    perAssemblyNetWeightKg = isSinglePieceCatalogNet
      ? qtyPerAssembly * explicitNet
      : explicitNet;
  } else if (catalogUnitWeight > 0) {
    perAssemblyNetWeightKg = qtyPerAssembly * catalogUnitWeight;
  }

  let perAssemblyGrossWeightKg = 0;
  if (explicitGross > 0) {
    const isSinglePieceCatalogGross =
      qtyPerAssembly > 1 &&
      catalogUnitWeight > 0 &&
      Math.abs(explicitGross - catalogUnitWeight) <= 1e-6 &&
      Math.abs(explicitGross - qtyPerAssembly * catalogUnitWeight) > 1e-6;
    if (isSinglePieceCatalogGross) {
      isLegacySinglePieceWeight = true;
      warnings.push(
        `وزن ناخالص ثبت‌شده (${explicitGross} kg) برابر وزن تک‌عددی کاتالوگ روی ضریب مصرف ${qtyPerAssembly} است.`
      );
    }
    perAssemblyGrossWeightKg = isSinglePieceCatalogGross
      ? qtyPerAssembly * explicitGross
      : explicitGross;
  } else if (perAssemblyNetWeightKg > 0) {
    perAssemblyGrossWeightKg =
      validScrapRatio > 0
        ? perAssemblyNetWeightKg / (1 - validScrapRatio)
        : perAssemblyNetWeightKg;
  }

  const hasValidWeight = perAssemblyGrossWeightKg > 0;
  const requiredWeightKg = hasValidWeight
    ? Math.round(safeAssemblyQty * perAssemblyGrossWeightKg * 1000) / 1000
    : 0;
  const isNonMassRawMaterial =
    catalogPart?.category === 'RAW_MATERIAL' && catalogPart.unit !== 'KG' && cmp.unit !== 'KG';
  const isWeightBased =
    cmp.unit === 'KG' ||
    (cmp.componentType === 'RAW_SHEET' && !isNonMassRawMaterial) ||
    (catalogPart?.category === 'RAW_MATERIAL' && catalogPart.unit === 'KG');
  const requiredQuantity = isWeightBased ? requiredWeightKg : componentPieceOrUnitQty;

  return {
    requiredQuantity,
    requiredWeightKg,
    perAssemblyGrossWeightKg: Math.round(perAssemblyGrossWeightKg * 10000) / 10000,
    perAssemblyNetWeightKg: Math.round(perAssemblyNetWeightKg * 10000) / 10000,
    hasValidWeight,
    warnings,
    isLegacySinglePieceWeight,
  };
}
