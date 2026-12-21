export type GaugeStatusType = 'CALIBRATED' | 'DUE_SOON' | 'EXPIRED' | 'OUT_OF_SERVICE';

export type GaugeTypeCode =
  | 'MICROMETER'
  | 'CALIPER'
  | 'CHECKING_FIXTURE'
  | 'CMM'
  | 'HEIGHT_GAUGE'
  | 'TORQUE_WRENCH'
  | 'OTHER';

export type EightDStatusType = 'OPEN' | 'IN_PROGRESS' | 'VERIFIED' | 'CLOSED';

export type PpapStatusType =
  | 'NOT_STARTED'
  | 'IN_PROGRESS'
  | 'SUBMITTED'
  | 'APPROVED'
  | 'INTERIM_APPROVED'
  | 'REJECTED';

export const GAUGE_STATUS_LABELS_FA: Record<GaugeStatusType, string> = {
  CALIBRATED: 'کالیبره و معتبر',
  DUE_SOON: 'نزدیک سررسید کالیبراسیون',
  EXPIRED: 'منقضی‌شده (قفل ثبت بازرسی)',
  OUT_OF_SERVICE: 'خارج از سرویس',
};

export const GAUGE_TYPE_LABELS_FA: Record<GaugeTypeCode, string> = {
  MICROMETER: 'میکرومتر',
  CALIPER: 'کولیس',
  CHECKING_FIXTURE: 'فیکسچر کنترلی قطعه',
  CMM: 'دستگاه CMM',
  HEIGHT_GAUGE: 'ارتفاع‌سنج',
  TORQUE_WRENCH: 'ترکمتر (گشتاورسنج)',
  OTHER: 'سایر ابزارهای اندازه‌گیری',
};

export const EIGHT_D_STATUS_LABELS_FA: Record<EightDStatusType, string> = {
  OPEN: 'باز',
  IN_PROGRESS: 'در حال اقدام',
  VERIFIED: 'تایید اثربخشی',
  CLOSED: 'بسته‌شده و استانداردسازی‌شده',
};

export const PPAP_STATUS_LABELS_FA: Record<PpapStatusType, string> = {
  NOT_STARTED: 'شروع‌نشده',
  IN_PROGRESS: 'در حال تکمیل مدارک',
  SUBMITTED: 'ارسال‌شده به مشتری / ساپکو',
  APPROVED: 'تایید کامل (Approved)',
  INTERIM_APPROVED: 'تایید موقت (Interim)',
  REJECTED: 'ردشده / نیازمند اصلاح',
};

export const CONTROL_PLAN_STATUS_LABELS_FA: Record<string, string> = {
  DRAFT: 'پیش‌نویس',
  REVIEW: 'در حال بازبینی',
  APPROVED: 'تاییدشده',
};

export interface GaugeCalibrationRecordDto {
  id: string;
  gaugeId: string;
  certificateNumber: string;
  labName: string;
  calibratedAt: string;
  nextDueAt: string;
  measurementError: number | null;
  uncertainty: number | null;
  result: string;
  performedBy: string | null;
  notes: string | null;
  createdAt: string;
}

export interface MeasuringGaugeDto {
  id: string;
  assetCode: string;
  name: string;
  gaugeType: GaugeTypeCode;
  serialNumber: string | null;
  manufacturer: string | null;
  model: string | null;
  measurementRange: string | null;
  resolution: string | null;
  accuracySpec: string | null;
  location: string | null;
  custodianName: string | null;
  calibrationCycleDays: number;
  lastCalibratedAt: string | null;
  nextCalibrationDueAt: string | null;
  status: GaugeStatusType;
  daysUntilDue: number | null;
  notes: string | null;
  active: boolean;
  calibrationRecords?: GaugeCalibrationRecordDto[];
}

export interface SpcCharacteristicDto {
  id: string;
  code: string;
  name: string;
  partId: string;
  partCode: string;
  partName: string;
  machineId: string | null;
  machineCode: string | null;
  machineName: string | null;
  stationName: string;
  unit: string;
  nominal: number;
  usl: number;
  lsl: number;
  subgroupSize: number;
  isCritical: boolean;
  notes: string | null;
  active: boolean;
  sampleCount: number;
}

export interface SpcSampleDto {
  id: string;
  characteristicId: string;
  gaugeId: string | null;
  gaugeCode: string | null;
  subgroupNumber: number;
  subgroupSize: number;
  values: number[];
  sampleMean: number;
  sampleRange: number;
  shiftCode: string;
  moNumber: string | null;
  operatorName: string;
  measuredAt: string;
  notes: string | null;
}

export interface SpcRuleViolation {
  subgroupNumber: number;
  sampleId: string;
  chart: 'XBAR' | 'R';
  ruleCode: 'WE_RULE_1_OOC' | 'WE_RULE_2_2OF3_2SIGMA' | 'WE_RULE_3_4OF5_1SIGMA' | 'WE_RULE_4_7_SIDE' | 'WE_RULE_5_7_TREND';
  severity: 'CRITICAL' | 'WARNING';
  messageFa: string;
  value: number;
}

export interface SpcAnalysisResponseDto {
  characteristic: SpcCharacteristicDto;
  insufficientData: boolean;
  message: string | null;
  constants: {
    n: number;
    A2: number;
    D3: number;
    D4: number;
    d2: number;
  };
  subgroupCount: number;
  totalObservations: number;
  xDoubleBar: number | null;
  rBar: number | null;
  uclX: number | null;
  lclX: number | null;
  uclR: number | null;
  lclR: number | null;
  sigmaWithin: number | null;
  sigmaOverall: number | null;
  cp: number | null;
  cpk: number | null;
  pp: number | null;
  ppk: number | null;
  capabilityStatus: 'CAPABLE' | 'MARGINAL' | 'NOT_CAPABLE' | 'INSUFFICIENT_DATA';
  points: Array<{
    sampleId: string;
    subgroupNumber: number;
    label: string;
    measuredAt: string;
    shiftCode: string;
    moNumber: string | null;
    operatorName: string;
    gaugeCode: string | null;
    values: number[];
    mean: number;
    range: number;
    outOfControlX: boolean;
    outOfControlR: boolean;
  }>;
  violations: SpcRuleViolation[];
}

export interface EightDTeamMember {
  name: string;
  role: string;
  department: string;
}

export interface EightDFiveWhyItem {
  step: number;
  question: string;
  answer: string;
}

export interface QualityEightDReportDto {
  id: string;
  reportNumber: string;
  nonconformanceId: string;
  ncrNumber: string;
  partCode?: string;
  partName?: string;
  defectLabelFa?: string;
  severity?: string;
  status: EightDStatusType;
  title: string;
  d1Team: EightDTeamMember[];
  d2ProblemDescription: string;
  d3ContainmentAction: string;
  d4RootCauseAnalysis: string;
  d4FiveWhys: EightDFiveWhyItem[];
  d5PermanentCorrectiveAction: string;
  d6ImplementationValidation: string;
  d7PreventiveStandardization: string;
  d8TeamRecognitionClosure: string;
  completenessPercent: number;
  targetCloseDate: string | null;
  closedAt: string | null;
  createdBy: string;
  updatedBy: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface PfmeaRiskItem {
  id: string;
  processStep: string;
  failureMode: string;
  effect: string;
  cause: string;
  severity: number; // 1..10
  occurrence: number; // 1..10
  detection: number; // 1..10
  rpn: number; // S * O * D
  currentControls: string;
  recommendedAction: string;
  owner: string;
  status: 'OPEN' | 'IN_PROGRESS' | 'DONE';
}

export interface PpapDocumentChecklistItem {
  elementNumber: number; // 1..18
  titleFa: string;
  required: boolean;
  status: 'NOT_STARTED' | 'IN_PROGRESS' | 'READY' | 'NA';
  referenceCode?: string;
}

export interface PartQualityEngineeringDossierDto {
  id: string;
  partId: string;
  partCode: string;
  partName: string;
  customerName: string;
  ppapLevel: number;
  ppapStatus: PpapStatusType;
  pswNumber: string | null;
  pswDate: string | null;
  controlPlanVersion: string | null;
  controlPlanStatus: string;
  pfmeaVersion: string | null;
  pfmeaItems: PfmeaRiskItem[];
  documentsChecklist: PpapDocumentChecklistItem[];
  maxRpn: number;
  highRiskCount: number; // RPN >= 100
  notes: string | null;
  updatedBy: string | null;
  updatedAt: string;
}

export const DEFAULT_PPAP_18_ELEMENTS: PpapDocumentChecklistItem[] = [
  { elementNumber: 1, titleFa: 'سوابق طراحی (Design Records)', required: true, status: 'NOT_STARTED' },
  { elementNumber: 2, titleFa: 'مدارک تغییرات مهندسی (Engineering Change Docs)', required: false, status: 'NOT_STARTED' },
  { elementNumber: 3, titleFa: 'تاییدیه مهندسی مشتری (Customer Eng. Approval)', required: false, status: 'NOT_STARTED' },
  { elementNumber: 4, titleFa: 'تحلیل DFMEA', required: false, status: 'NOT_STARTED' },
  { elementNumber: 5, titleFa: 'نمودار جریان فرآیند (Process Flow Diagram)', required: true, status: 'NOT_STARTED' },
  { elementNumber: 6, titleFa: 'تحلیل PFMEA', required: true, status: 'NOT_STARTED' },
  { elementNumber: 7, titleFa: 'طرح کنترل (Control Plan)', required: true, status: 'NOT_STARTED' },
  { elementNumber: 8, titleFa: 'مطالعات سیستم اندازه‌گیری (MSA / GR&R)', required: true, status: 'NOT_STARTED' },
  { elementNumber: 9, titleFa: 'نتایج ابعادی (Dimensional Results)', required: true, status: 'NOT_STARTED' },
  { elementNumber: 10, titleFa: 'سوابق تست مواد و عملکرد', required: true, status: 'NOT_STARTED' },
  { elementNumber: 11, titleFa: 'مطالعات اولیه فرآیند (SPC / Cp & Cpk)', required: true, status: 'NOT_STARTED' },
  { elementNumber: 12, titleFa: 'مستندات آزمایشگاه معتبر', required: true, status: 'NOT_STARTED' },
  { elementNumber: 13, titleFa: 'گزارش تایید ظاهری (AAR)', required: false, status: 'NOT_STARTED' },
  { elementNumber: 14, titleFa: 'قطعات نمونه تولیدی', required: true, status: 'NOT_STARTED' },
  { elementNumber: 15, titleFa: 'نمونه مرجع (Master Sample)', required: true, status: 'NOT_STARTED' },
  { elementNumber: 16, titleFa: 'وسایل و فیکسچرهای کنترلی (Checking Aids)', required: true, status: 'NOT_STARTED' },
  { elementNumber: 17, titleFa: 'الزامات خاص مشتری (CSR / SAPCO)', required: true, status: 'NOT_STARTED' },
  { elementNumber: 18, titleFa: 'برگه تضمین قطعه (PSW)', required: true, status: 'NOT_STARTED' },
];
