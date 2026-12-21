export type DieLifecycleStatus =
  | 'READY'
  | 'ON_MACHINE'
  | 'SERVICE_DUE'
  | 'MAINTENANCE'
  | 'CALIBRATION'
  | 'RETIRED';

export const DIE_LIFECYCLE_STATUS_LABELS: Record<DieLifecycleStatus, string> = {
  READY: 'آماده نصب روی پرس',
  ON_MACHINE: 'نصب‌شده روی پرس',
  SERVICE_DUE: 'هشدار سرویس / نیازمند تیزکاری',
  MAINTENANCE: 'در حال تعمیر و تیزکاری',
  CALIBRATION: 'انتظار بازبینی ابعادی پس از سرویس',
  RETIRED: 'از رده خارج',
};

export interface PostServiceMeasurementItem {
  dimensionLabel: string;
  nominalMm: number;
  toleranceMm: number;
  measuredMm: number;
  ok: boolean;
}

export interface DieCompatibleMachineDto {
  machineId: string;
  machineCode: string;
  machineName: string;
  tonnageCapacity: number | null;
  isOptimal: boolean;
  adapterPlateRequired: boolean;
  adapterPlateCode: string | null;
  clampingType: string | null;
  setupDifficulty: string | null;
  tonnageSufficient: boolean;
}

export interface DieMountLogDto {
  id: string;
  mountNumber: string;
  dieId: string;
  dieCode: string;
  dieName: string;
  machineId: string;
  machineCode: string;
  machineName: string;
  installerName: string;
  unmountedByName: string | null;
  mountedAt: string;
  unmountedAt: string | null;
  strokesAtMount: number;
  strokesAtUnmount: number | null;
  strokesProduced: number;
  adapterPlateUsed: boolean;
  clampingType: string | null;
  compatibilityVerified: boolean;
  compatibilityNotes: string | null;
  status: 'MOUNTED' | 'UNMOUNTED';
  notes: string | null;
}

export interface DieToolRoomServiceLogDto {
  id: string;
  dieId: string | null;
  dieCode: string;
  dieName: string;
  maintenanceRequestId: string | null;
  serviceType: string;
  strokesAtService: number;
  nextLimitStrokes: number;
  performedBy: string;
  postServiceInspectionPassed: boolean | null;
  postServiceInspectorName: string | null;
  postServiceInspectedAt: string | null;
  postServiceMeasurements: PostServiceMeasurementItem[];
  notes: string | null;
  performedAt: string;
}

export interface DieToolRoomItemDto {
  id: string;
  code: string;
  name: string;
  partId: string;
  partCode: string;
  partName: string;
  dieFamily: string | null;
  tonnageRequired: number;
  status: DieLifecycleStatus;
  storageLocation: string | null;
  currentStrokes: number;
  lastMaintenanceStrokes: number;
  strokesBetweenSharpening: number;
  totalStrokeTarget: number;
  strokesSinceService: number;
  remainingUntilSharpening: number;
  sharpeningUsagePercent: number;
  serviceDue: boolean;
  activeMount: DieMountLogDto | null;
  latestServiceLog: DieToolRoomServiceLogDto | null;
  compatibleMachines: DieCompatibleMachineDto[];
  openMaintenanceRequestId: string | null;
  openMaintenanceRequestNumber: string | null;
}

export interface DieToolRoomOverviewDto {
  summary: {
    totalDies: number;
    readyCount: number;
    onMachineCount: number;
    serviceDueCount: number;
    inMaintenanceCount: number;
    awaitingInspectionCount: number;
  };
  dies: DieToolRoomItemDto[];
  recentMounts: DieMountLogDto[];
  recentServices: DieToolRoomServiceLogDto[];
}
