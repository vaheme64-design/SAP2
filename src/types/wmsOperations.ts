export interface WarehouseBinUtilizationDto {
  id: string;
  warehouseId: string;
  warehouseCode: string;
  warehouseName: string;
  code: string;
  aisle: string | null;
  rack: string | null;
  shelf: string | null;
  bin: string | null;
  maxCapacityKg: number | null;
  currentWeightKg: number;
  availableCapacityKg: number | null;
  utilizationPercent: number | null;
  active: boolean;
}

export interface BinTransferResultDto {
  documentId: string;
  documentNumber: string;
  idempotentReplay: boolean;
  warehouseId: string;
  warehouseName: string;
  sourceLocationId: string;
  sourceLocationCode: string;
  targetLocationId: string;
  targetLocationCode: string;
  partId: string;
  partCode: string;
  partName: string;
  quantity: number;
  weightKg: number;
  physicalCoilId: string | null;
  targetWeightAfterKg: number;
  targetMaxCapacityKg: number | null;
  transferredAt: string;
}

export type PickingPriorityTier =
  | 'USABLE_OFFCUT'
  | 'PARTIALLY_ISSUED_COIL'
  | 'FULL_COIL';

export interface PickingSuggestionItemDto {
  priorityTier: PickingPriorityTier;
  priorityRank: 1 | 2 | 3;
  priorityLabelFa: string;
  sourceType: 'OFFCUT' | 'COIL';
  sourceId: string;
  code: string;
  materialGrade: string;
  thicknessMm: number;
  widthMm: number;
  lengthMm: number | null;
  availableWeightKg: number;
  recommendedPickKg: number;
  receiptDate: string;
  warehouseCode: string;
  locationCode: string | null;
  physicalStatus: string;
  qualityStatus: string;
  ownership: string | null;
  matchNotes: string;
}

export interface PickingSuggestionsResponseDto {
  requestedWeightKg: number;
  coveredWeightKg: number;
  shortageWeightKg: number;
  materialGrade: string | null;
  thicknessMm: number | null;
  requiredWidthMm: number | null;
  offcutCount: number;
  partialCoilCount: number;
  fullCoilCount: number;
  suggestions: PickingSuggestionItemDto[];
}

export const PICKING_TIER_LABELS_FA: Record<PickingPriorityTier, string> = {
  USABLE_OFFCUT: '۱. نوار مازاد قابل مصرف',
  PARTIALLY_ISSUED_COIL: '۲. سرکلاف باز (FIFO)',
  FULL_COIL: '۳. کلاف کامل (FIFO)',
};
