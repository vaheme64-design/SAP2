/**
 * Universal Unit-of-Measure (UOM) & BOM-to-Warehouse Conversion Engine
 * موتور جامع واحدهای سنجش (متر، سانتی‌متر، میلی‌متر، حلقه/رول، کیلوگرم، گرم، عدد، ست، لیتر)
 * و تبدیل خودکار واحد مصرف در BOM به واحد موجودی انبار (مثلاً حلقه ۳۰/۵۰ متری لاستیک ⇄ سانتی‌متر مصرفی).
 */

export type ExtendedUnitOfMeasure =
  | 'PCS'
  | 'KG'
  | 'G'
  | 'M'
  | 'CM'
  | 'MM'
  | 'ROLL'
  | 'SET'
  | 'LITER'
  | 'SHEET'
  | 'COIL'
  | 'PALLET';

export type BomConsumptionFlowMode =
  | 'DIRECT_WITH_UOM_CONVERSION'   // مصرف مستقیم از مواد اولیه انبار با تبدیل واحد خودکار (بدون نیاز به دستور کار برش مجزا)
  | 'INTERMEDIATE_CUT_OPERATION';  // تبدیل/برش میانی در مسیر تولید یا دستور کار فرعی (Sub-MO) پیش از مونتاژ

export interface BomUomConversionMeta {
  stockUnit: string;                     // واحد نگهداری و رسید در انبار (مثلاً ROLL یا M یا KG)
  packSizeValue?: number;                // مقدار داخل هر حلقه/بسته (مثلاً 30 یا 50)
  packSizeUnit?: string;                 // واحد مقدار داخل حلقه/بسته (مثلاً M یا CM یا KG یا PCS)
  uomConversionFactor: number;           // ضریب تبدیل ۱ واحد مصرف BOM به واحد انبار (stockQty = bomQty * factor)
  consumptionFlowMode: BomConsumptionFlowMode;
}

export interface UomCatalogEntry {
  code: ExtendedUnitOfMeasure;
  labelFa: string;
  shortFa: string;
  family: 'COUNT' | 'MASS' | 'LENGTH' | 'VOLUME' | 'PACK';
  descriptionFa: string;
}

export const STANDARD_UOM_OPTIONS: UomCatalogEntry[] = [
  { code: 'PCS', labelFa: 'عدد (PCS)', shortFa: 'عدد', family: 'COUNT', descriptionFa: 'قطعات پرسی، پیچ، مهره، خار و بوش شمارشی' },
  { code: 'KG', labelFa: 'کیلوگرم (KG)', shortFa: 'کیلوگرم', family: 'MASS', descriptionFa: 'وزن ورق، کویل، مواد خام و ضایعات' },
  { code: 'G', labelFa: 'گرم (G)', shortFa: 'گرم', family: 'MASS', descriptionFa: 'مواد مصرفی کم‌وزن، چسب و پودر رنگ' },
  { code: 'M', labelFa: 'متر (M)', shortFa: 'متر', family: 'LENGTH', descriptionFa: 'نوار لاستیکی، پروفیل، شلنگ و سیم متری' },
  { code: 'CM', labelFa: 'سانتی‌متر (CM)', shortFa: 'سانتی‌متر', family: 'LENGTH', descriptionFa: 'طول برش لاستیک، نوار آب‌بندی و لبه در BOM' },
  { code: 'MM', labelFa: 'میلی‌متر (MM)', shortFa: 'میلی‌متر', family: 'LENGTH', descriptionFa: 'طول برش دقیق میلی‌متری' },
  { code: 'ROLL', labelFa: 'حلقه / رول (ROLL)', shortFa: 'حلقه', family: 'PACK', descriptionFa: 'حلقه یا رول لاستیک/نوار (مثلاً حلقه‌های ۳۰ یا ۵۰ متری)' },
  { code: 'SET', labelFa: 'ست / دست (SET)', shortFa: 'ست', family: 'PACK', descriptionFa: 'مجموعه یا ست قطعات جفتی' },
  { code: 'LITER', labelFa: 'لیتر (LITER)', shortFa: 'لیتر', family: 'VOLUME', descriptionFa: 'رنگ مایع، تینر، روغن و مواد شیمیایی' },
  { code: 'SHEET', labelFa: 'برگ ورق (SHEET)', shortFa: 'برگ', family: 'PACK', descriptionFa: 'ورق شیت برش‌خورده' },
  { code: 'COIL', labelFa: 'کلاف ورق (COIL)', shortFa: 'کلاف', family: 'PACK', descriptionFa: 'کلاف فیزیکی ورق فولادی' },
  { code: 'PALLET', labelFa: 'پالت (PALLET)', shortFa: 'پالت', family: 'PACK', descriptionFa: 'بسته‌بندی پالت ساپکو' },
];

const UOM_MAP = new Map<string, UomCatalogEntry>(
  STANDARD_UOM_OPTIONS.map(u => [u.code, u])
);

export function normalizeUomCode(unit?: string | null): string {
  const raw = String(unit || 'PCS').trim().toUpperCase();
  if (!raw) return 'PCS';
  if (raw === 'کیلوگرم' || raw === 'KILOGRAM') return 'KG';
  if (raw === 'گرم' || raw === 'GRAM') return 'G';
  if (raw === 'عدد' || raw === 'PIECE') return 'PCS';
  if (raw === 'متر' || raw === 'METER' || raw === 'MTR') return 'M';
  if (raw === 'سانتی‌متر' || raw === 'سانتی متر' || raw === 'CENTIMETER') return 'CM';
  if (raw === 'میلی‌متر' || raw === 'میلی متر' || raw === 'MILLIMETER') return 'MM';
  if (raw === 'حلقه' || raw === 'رول') return 'ROLL';
  if (raw === 'ست' || raw === 'دست') return 'SET';
  if (raw === 'لیتر' || raw === 'L' || raw === 'LTR') return 'LITER';
  if (raw === 'برگ' || raw === 'شیت') return 'SHEET';
  if (raw === 'کلاف') return 'COIL';
  if (raw === 'پالت') return 'PALLET';
  return raw;
}

export function getUomShortLabelFa(unit?: string | null): string {
  const code = normalizeUomCode(unit);
  return UOM_MAP.get(code)?.shortFa || code;
}

export function getUomFullLabelFa(unit?: string | null): string {
  const code = normalizeUomCode(unit);
  return UOM_MAP.get(code)?.labelFa || code;
}

export function isPackBasedUnit(unit?: string | null): boolean {
  const code = normalizeUomCode(unit);
  return code === 'ROLL' || code === 'COIL' || code === 'SHEET' || code === 'PALLET' || code === 'SET';
}

export function isLengthUnit(unit?: string | null): boolean {
  const code = normalizeUomCode(unit);
  return code === 'M' || code === 'CM' || code === 'MM';
}

export function isMassUnit(unit?: string | null): boolean {
  const code = normalizeUomCode(unit);
  return code === 'KG' || code === 'G';
}

export function isDiscreteCountUnit(unit?: string | null): boolean {
  const code = normalizeUomCode(unit);
  return code === 'PCS' || code === 'SET';
}

/**
 * Rounds calculated quantities according to unit of measure:
 * - Discrete counting units (PCS, SET) are rounded UP to a whole integer
 *   (with floating-point noise <= 1e-6 ignored) so allocations never show fractional pieces.
 * - Continuous units (KG, G, M, CM, MM, ROLL, LITER, etc.) keep up to 3 decimal places.
 */
export function roundQuantityByUom(qty: number, unit?: string | null): number {
  if (!Number.isFinite(qty) || qty <= 0) return 0;
  const normalized = Math.round(qty * 1_000_000) / 1_000_000;
  if (normalized <= 1e-6) return 0;
  if (isDiscreteCountUnit(unit)) {
    return Math.ceil(normalized - 1e-6);
  }
  return Math.round(normalized * 1000) / 1000;
}

const LENGTH_IN_METERS: Record<string, number> = {
  M: 1,
  CM: 0.01,
  MM: 0.001,
};

const MASS_IN_KG: Record<string, number> = {
  KG: 1,
  G: 0.001,
};

export function getDirectMetricConversionFactor(fromUnit: string, toUnit: string): number | null {
  const from = normalizeUomCode(fromUnit);
  const to = normalizeUomCode(toUnit);
  if (from === to) return 1;
  if (LENGTH_IN_METERS[from] && LENGTH_IN_METERS[to]) {
    return LENGTH_IN_METERS[from] / LENGTH_IN_METERS[to];
  }
  if (MASS_IN_KG[from] && MASS_IN_KG[to]) {
    return MASS_IN_KG[from] / MASS_IN_KG[to];
  }
  return null;
}

export interface ComputedUomConversion {
  consumptionUnit: string;
  stockUnit: string;
  factorToStockUnit: number;     // stockQty = bomQty * factorToStockUnit
  unitsPerOneStockUnit: number;  // 1 stockUnit = X consumptionUnits
  isSameUnit: boolean;
  isAutoMetric: boolean;
  needsPackSize: boolean;
  formulaFa: string;
}

/**
 * Computes exact conversion factor from BOM consumption unit to Warehouse stock unit.
 * Example: consumptionUnit='CM', stockUnit='ROLL', packSizeValue=50, packSizeUnit='M'
 *   -> 1 ROLL = 50 M = 5000 CM -> factorToStockUnit = 0.0002 ROLL per CM.
 */
export function computeBomToStockConversion(params: {
  consumptionUnit?: string | null;
  stockUnit?: string | null;
  packSizeValue?: number | null;
  packSizeUnit?: string | null;
  explicitFactor?: number | null;
}): ComputedUomConversion {
  const consumptionUnit = normalizeUomCode(params.consumptionUnit || 'PCS');
  const stockUnit = normalizeUomCode(params.stockUnit || consumptionUnit);
  const cShort = getUomShortLabelFa(consumptionUnit);
  const sShort = getUomShortLabelFa(stockUnit);

  if (consumptionUnit === stockUnit) {
    return {
      consumptionUnit,
      stockUnit,
      factorToStockUnit: 1,
      unitsPerOneStockUnit: 1,
      isSameUnit: true,
      isAutoMetric: true,
      needsPackSize: false,
      formulaFa: `هم‌واحد (${cShort} = ${sShort})`,
    };
  }

  // Case 1: Direct metric conversion (e.g., CM -> M, MM -> M, G -> KG)
  const direct = getDirectMetricConversionFactor(consumptionUnit, stockUnit);
  if (direct !== null) {
    const inv = 1 / direct;
    const invDisplay = Number(inv.toFixed(6));
    return {
      consumptionUnit,
      stockUnit,
      factorToStockUnit: direct,
      unitsPerOneStockUnit: inv,
      isSameUnit: false,
      isAutoMetric: true,
      needsPackSize: false,
      formulaFa: `هر ۱ ${sShort} = ${invDisplay} ${cShort}`,
    };
  }

  // Case 2: Pack/Roll size provided (e.g., 1 ROLL = 30 M or 50 M, consumed in CM)
  const packVal = Number(params.packSizeValue || 0);
  const packUnit = normalizeUomCode(params.packSizeUnit || (isLengthUnit(consumptionUnit) ? 'M' : consumptionUnit));
  if (Number.isFinite(packVal) && packVal > 0) {
    const packToConsumption = getDirectMetricConversionFactor(packUnit, consumptionUnit);
    if (packToConsumption !== null) {
      const unitsPerOneStock = packVal * packToConsumption;
      const factor = 1 / unitsPerOneStock;
      const pShort = getUomShortLabelFa(packUnit);
      return {
        consumptionUnit,
        stockUnit,
        factorToStockUnit: factor,
        unitsPerOneStockUnit: unitsPerOneStock,
        isSameUnit: false,
        isAutoMetric: false,
        needsPackSize: false,
        formulaFa:
          packUnit !== consumptionUnit
            ? `هر ۱ ${sShort} = ${packVal} ${pShort} = ${Number(unitsPerOneStock.toFixed(2))} ${cShort}`
            : `هر ۱ ${sShort} = ${packVal} ${cShort}`,
      };
    }
  }

  // Case 3: Explicit custom factor provided
  const explicit = Number(params.explicitFactor || 0);
  if (Number.isFinite(explicit) && explicit > 0) {
    const inv = 1 / explicit;
    return {
      consumptionUnit,
      stockUnit,
      factorToStockUnit: explicit,
      unitsPerOneStockUnit: inv,
      isSameUnit: false,
      isAutoMetric: false,
      needsPackSize: false,
      formulaFa: `هر ۱ ${sShort} = ${Number(inv.toFixed(4))} ${cShort}`,
    };
  }

  return {
    consumptionUnit,
    stockUnit,
    factorToStockUnit: 1,
    unitsPerOneStockUnit: 1,
    isSameUnit: false,
    isAutoMetric: false,
    needsPackSize: true,
    formulaFa: `نیاز به تعیین ضریب تبدیل (${sShort} ⇄ ${cShort})`,
  };
}

export function convertBomQuantityToStockQuantity(
  bomQty: number,
  params: {
    consumptionUnit?: string | null;
    stockUnit?: string | null;
    packSizeValue?: number | null;
    packSizeUnit?: string | null;
    explicitFactor?: number | null;
  }
): { stockQty: number; stockUnit: string; conversion: ComputedUomConversion } {
  const safeQty = Number.isFinite(bomQty) && bomQty > 0 ? bomQty : 0;
  const conversion = computeBomToStockConversion(params);
  const stockQty = Math.round(safeQty * conversion.factorToStockUnit * 1000000) / 1000000;
  return {
    stockQty,
    stockUnit: conversion.stockUnit,
    conversion,
  };
}

const UOM_META_PREFIX = '<!--KPIMS_UOM:';
const UOM_META_SUFFIX = '-->';

export function encodeBomUomMetaIntoNotes(
  plainNotes: string | undefined | null,
  meta?: Partial<BomUomConversionMeta> | null
): string | null {
  const cleanNotes = stripBomUomMetaFromNotes(plainNotes).trim();
  if (!meta || (!meta.stockUnit && !meta.packSizeValue && !meta.consumptionFlowMode && !meta.uomConversionFactor)) {
    return cleanNotes || null;
  }
  const payload: BomUomConversionMeta = {
    stockUnit: normalizeUomCode(meta.stockUnit || 'PCS'),
    packSizeValue:
      meta.packSizeValue !== undefined && Number.isFinite(Number(meta.packSizeValue)) && Number(meta.packSizeValue) > 0
        ? Number(meta.packSizeValue)
        : undefined,
    packSizeUnit: meta.packSizeUnit ? normalizeUomCode(meta.packSizeUnit) : undefined,
    uomConversionFactor:
      meta.uomConversionFactor !== undefined && Number.isFinite(Number(meta.uomConversionFactor)) && Number(meta.uomConversionFactor) > 0
        ? Number(meta.uomConversionFactor)
        : 1,
    consumptionFlowMode:
      meta.consumptionFlowMode === 'INTERMEDIATE_CUT_OPERATION'
        ? 'INTERMEDIATE_CUT_OPERATION'
        : 'DIRECT_WITH_UOM_CONVERSION',
  };
  const encoded = `${UOM_META_PREFIX}${JSON.stringify(payload)}${UOM_META_SUFFIX}`;
  return cleanNotes ? `${cleanNotes}\n${encoded}` : encoded;
}

export function stripBomUomMetaFromNotes(rawNotes?: string | null): string {
  if (!rawNotes) return '';
  const start = rawNotes.indexOf(UOM_META_PREFIX);
  if (start === -1) return rawNotes;
  const end = rawNotes.indexOf(UOM_META_SUFFIX, start);
  if (end === -1) return rawNotes;
  return `${rawNotes.slice(0, start)}${rawNotes.slice(end + UOM_META_SUFFIX.length)}`.trim();
}

export function decodeBomUomMetaFromNotes(rawNotes?: string | null): {
  plainNotes: string;
  meta?: BomUomConversionMeta;
} {
  if (!rawNotes) return { plainNotes: '' };
  const start = rawNotes.indexOf(UOM_META_PREFIX);
  if (start === -1) return { plainNotes: rawNotes };
  const end = rawNotes.indexOf(UOM_META_SUFFIX, start);
  if (end === -1) return { plainNotes: rawNotes };

  const jsonStr = rawNotes.slice(start + UOM_META_PREFIX.length, end);
  const plainNotes = `${rawNotes.slice(0, start)}${rawNotes.slice(end + UOM_META_SUFFIX.length)}`.trim();
  try {
    const parsed = JSON.parse(jsonStr);
    if (parsed && typeof parsed === 'object') {
      return {
        plainNotes,
        meta: {
          stockUnit: normalizeUomCode(parsed.stockUnit || 'PCS'),
          packSizeValue:
            parsed.packSizeValue !== undefined && Number(parsed.packSizeValue) > 0
              ? Number(parsed.packSizeValue)
              : undefined,
          packSizeUnit: parsed.packSizeUnit ? normalizeUomCode(parsed.packSizeUnit) : undefined,
          uomConversionFactor:
            parsed.uomConversionFactor !== undefined && Number(parsed.uomConversionFactor) > 0
              ? Number(parsed.uomConversionFactor)
              : 1,
          consumptionFlowMode:
            parsed.consumptionFlowMode === 'INTERMEDIATE_CUT_OPERATION'
              ? 'INTERMEDIATE_CUT_OPERATION'
              : 'DIRECT_WITH_UOM_CONVERSION',
        },
      };
    }
  } catch {
    // ignore malformed marker
  }
  return { plainNotes };
}
