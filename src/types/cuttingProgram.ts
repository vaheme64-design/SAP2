/**
 * KPIMS - Coil Cutting Program (برنامه برشکاری ورق رول — FR-023-01-1398/03/02)
 *
 * Exact steel coil cutting weight formula (specific gravity 7.85 g/cm³):
 *   cutWeightKg = (thicknessMm * coilWidthMm * cutDimensionMm * 7.85 * sheetCount) / 1_000_000
 */

export const STEEL_DENSITY_G_CM3 = 7.85;

export function calculateExactCuttingWeightKg(
  thicknessMm: number,
  coilWidthMm: number,
  cutDimensionMm: number,
  sheetCount: number,
): number {
  const t = Number(thicknessMm);
  const w = Number(coilWidthMm);
  const l = Number(cutDimensionMm);
  const n = Number(sheetCount);
  if (!Number.isFinite(t) || !Number.isFinite(w) || !Number.isFinite(l) || !Number.isFinite(n)) {
    return 0;
  }
  if (t <= 0 || w <= 0 || l <= 0 || n <= 0) return 0;
  return (t * w * l * STEEL_DENSITY_G_CM3 * n) / 1_000_000;
}

export function roundCuttingWeightKg(exactKg: number): number {
  if (!Number.isFinite(exactKg) || exactKg <= 0) return 0;
  return Math.round(exactKg * 100) / 100;
}

export type CuttingQcStatus = 'PENDING' | 'APPROVED' | 'REJECTED';

export type CuttingProgramStatus =
  | 'DRAFT'
  | 'ISSUED'
  | 'IN_CUTTING'
  | 'COMPLETED'
  | 'CANCELLED';

/**
 * Reusable default cutting spec saved once per part (ابعاد برش پیش‌فرض هر قطعه).
 * Automatically pre-fills the cutting program row when the part is selected,
 * while remaining editable per individual cutting order.
 */
export interface PartCuttingSpec {
  partId: string;
  partCode: string;
  partName: string;
  defaultCutDimensionMm: number;
  defaultSideCutMm?: number | null;
  piecesPerStrip?: number | null;
  defaultRawMaterialCode?: string | null;
  notes?: string;
  updatedAt: string;
}

export interface CuttingProgramRow {
  id: string;
  rowNo: number;
  // مشخصات رول ورق (from Warehouse Coils / Raw Material Catalog)
  coilId?: string | null;
  coilCode?: string | null;
  thicknessMm: number;
  coilWidthMm: number;
  coilPackSerial: string;
  materialGrade: string;
  rawMaterialCode: string;
  rawMaterialPartId?: string | null;
  // مانده وزنی رول در لحظه صدور (برای ردگیری دقیق انبار)
  coilRemainingWeightBeforeKg?: number | null;
  coilRemainingWeightAfterKg?: number | null;
  // قطعه مرتبط (from Warehouse Parts Catalog)
  partId: string;
  partCode: string;
  partName: string;
  partAlias?: string;
  // مشخصات برنامه برش
  cutDimensionMm: number;
  sideCutMm?: number | null;
  sheetCount: number;
  cutWeightKg: number;
  // Optional helper for target pieces calculation (e.g. 7 pcs/band * 980 bands = 6,860 pcs)
  piecesPerStrip?: number | null;
  estimatedPartsQty?: number | null;
  // وضعیت QC و اجرا
  qcStatus: CuttingQcStatus;
  actualCutSheets?: number | null;
  // اتصال به شروع تولید هر قطعه (Manufacturing Order)
  manufacturingOrderId?: string | null;
  manufacturingOrderNumber?: string | null;
  manufacturingOrderStatus?: string | null;
  // اتصال به گام برشکاری در مسیر تولید (Routing) و تفکیک برش اولیه (مصرف مواد) از برش ثانویه (تقسیم سایز)
  routingStepNumber?: number | null;
  routingStepCode?: string | null;
  routingStepName?: string | null;
  cuttingRole?: 'PRIMARY_MATERIAL_CUT' | 'SECONDARY_SUB_CUT';
  consumesRawMaterial?: boolean;
  // در صورتی که رول/مواد قبلاً در بخش «بارگذاری مواد» برای همین MO صادر شده باشد (جلوگیری از کسر مجدد انبار)
  materialAlreadyIssuedOnMo?: boolean;
  // اتصال به سند خروجی انبار (حواله ۲۶۱ / کسر از رول و بارگذاری مواد)
  warehouseIssueDocId?: string | null;
  warehouseIssueDocNumber?: string | null;
  warehouseIssuedWeightKg?: number | null;
  warehouseIssuedAt?: string | null;
}

export interface CuttingProgramDocument {
  id: string;
  cuttingNumber: string; // شماره برش (مثلاً 405192)
  programDateJalali: string; // تاریخ شمسی (مثلاً 1405/09/24)
  programDateIso: string; // YYYY-MM-DD
  dayOfWeekFa: string; // روز (مثلاً سه شنبه)
  operatorCode: string; // کد اپراتور (مثلاً 1020)
  operatorName?: string;
  formCode: string; // FR-023-01-1398/03/02
  status: CuttingProgramStatus;
  rows: CuttingProgramRow[];
  totalWeightKg: number; // وزن کل رول مصرفه (کیلوگرم)
  warehouseIssuedWeightKg?: number; // مجموع وزن ثبت‌شده در حواله ۲۶۱ انبار
  warehouseIssuedAt?: string | null;
  warehouseIssueDocNumbers?: string[];
  notes: string; // توضیحات
  createdBy?: string;
  createdAt: string;
  updatedAt: string;
}

