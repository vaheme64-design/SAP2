export interface SlittingDemandItem {
  id: string;
  partId?: string | null;
  partCode: string;
  partName: string;
  stripWidthMm: number;
  requiredStrips?: number | null;
  priority?: number;
  moNumber?: string | null;
}

export interface SlittingPatternCutItem {
  demandId: string;
  partId: string | null;
  partCode: string;
  partName: string;
  stripWidthMm: number;
  count: number;
  totalWidthMm: number;
  moNumber: string | null;
}

export interface SlittingPatternResult {
  rank: number;
  cuts: SlittingPatternCutItem[];
  totalStrips: number;
  usedStripWidthMm: number;
  kerfLossMm: number;
  edgeTrimMm: number;
  remnantWidthMm: number;
  totalWasteMm: number;
  trimWastePercent: number;
  effectiveWastePercent: number;
  utilizationPercent: number;
  canSaveOffcut: boolean;
  patternLabel: string;
}

export interface SlittingOptimizationResponse {
  coilWidthMm: number;
  edgeTrimPerSideMm: number;
  totalEdgeTrimMm: number;
  bladeKerfMm: number;
  usableWidthMm: number;
  minUsableOffcutWidthMm: number;
  patterns: SlittingPatternResult[];
}

export interface CuttingSlittingPlanDto {
  id: string;
  planNumber: string;
  coilId: string | null;
  coilCode: string;
  coilWidthMm: number;
  coilThicknessMm: number;
  materialGrade: string;
  bladeKerfMm: number;
  edgeTrimMm: number;
  usedWidthMm: number;
  remnantWidthMm: number;
  trimWasteMm: number;
  trimWastePercent: number;
  pattern: SlittingPatternResult;
  status: 'PROPOSED' | 'CONVERTED' | 'COMPLETED';
  cuttingProgramId: string | null;
  cuttingProgramNumber: string | null;
  generatedOffcutId: string | null;
  generatedOffcutCode: string | null;
  createdBy: string;
  notes: string | null;
  createdAt: string;
  updatedAt: string;
}
