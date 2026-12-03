import { DieMold, Machine, ProcessType } from '../types/inventory';

/**
 * 7 Standardized Production Lines matching real factory shop-floor operations:
 * 1. برشکاری (SHEARING): گیوتین رول‌بازکن (برش مستقیم باند) و گیوتین برش سایز کوچک مطابق قالب
 * 2. پرسکاری (PRESS): ۲۰+ دستگاه پرس ضربه‌ای/هیدرولیک — هر پرس تمام عملیات پرسکاری را انجام می‌دهد؛
 *    تطابق بر اساس تناژ قالب + قانون ماشین جایگزین با تناژ بالاتر مگر استثنای صریح کارشناس
 * 3. پرس جوش (SPOT_WELD): نقطه‌جوش، پیچ‌جوش، مهره‌جوش با تعویض سری (بدون نیاز به قالب پرس)
 * 4. جوشکاری CO2 (CO2_WELD): سلول‌های جوشکاری دستی و رباتیک CO2
 * 5. خط رنگ پودری (PAINT): اجرای هم‌زمان چند قطعه مختلف روی کانوایر/آویز خط رنگ
 * 6. مونتاژ (ASSEMBLY): ایستگاه‌های مونتاژ، پرچ و زیرمجموعه
 * 7. بسته‌بندی (PACKAGING): کنترل نهایی و بسته‌بندی
 */
export type FactoryProductionLineCode =
  | 'SHEARING'
  | 'PRESS'
  | 'SPOT_WELD'
  | 'CO2_WELD'
  | 'PAINT'
  | 'ASSEMBLY'
  | 'PACKAGING';

export type ShearingMachineMode = 'COIL_TO_BAND' | 'SHEET_TO_BLANK' | 'BOTH';

export type MachineExecutionMode = 'SINGLE_PART' | 'MULTI_PART_CONCURRENT';

export const SPOT_WELD_DEFAULT_HEADS = [
  'سری نقطه‌جوش',
  'سری پیچ‌جوش',
  'سری مهره‌جوش',
  'سری پروجکشن',
] as const;

export const PRESS_PROCESS_TYPES: ProcessType[] = [
  'BLANKING',
  'DRAWING',
  'PUNCH_FORM',
  'BENDING',
  'TRIMMING',
];

export interface FactoryLineStandard {
  code: FactoryProductionLineCode;
  name: string;
  shortName: string;
  description: string;
  defaultProcessType: ProcessType;
  defaultCapabilities: ProcessType[];
  prismaMachineType:
    | 'SHEARING_MACHINE'
    | 'HYDRAULIC_PRESS'
    | 'MECHANICAL_PRESS'
    | 'SPOT_WELDER'
    | 'CO2_WELDING_CELL'
    | 'PAINT_LINE'
    | 'ASSEMBLY_BENCH';
  requiresDie: boolean;
  tonnageSubstituteRule: boolean;
  executionMode: MachineExecutionMode;
  defaultMaxConcurrentParts: number;
  defaultHallName: string;
}

export const FACTORY_PRODUCTION_LINES: FactoryLineStandard[] = [
  {
    code: 'SHEARING',
    name: '۱. خط برشکاری (گیوتین و رول‌بازکن)',
    shortName: 'برشکاری',
    description: 'شامل گیوتین‌های رول‌بازکن (برش مستقیم باند) و گیوتین‌های برش سایز کوچک مطابق ابعاد قالب پرس',
    defaultProcessType: 'SHEARING',
    defaultCapabilities: ['SHEARING'],
    prismaMachineType: 'SHEARING_MACHINE',
    requiresDie: false,
    tonnageSubstituteRule: false,
    executionMode: 'SINGLE_PART',
    defaultMaxConcurrentParts: 1,
    defaultHallName: 'سالن برشکاری و نواربری',
  },
  {
    code: 'PRESS',
    name: '۲. خط پرسکاری (پرس‌های ضربه‌ای و هیدرولیک)',
    shortName: 'پرسکاری',
    description: 'تمامی پرس‌ها (۲۰+ دستگاه) قابلیت بلنک، فرم، پانچ، کشش، خم و دوربری دارند؛ تخصیص بر اساس تناژ قالب و امکان جایگزینی روی پرس تناژ بالاتر (مگر استثنای صریح کارشناس)',
    defaultProcessType: 'BLANKING',
    defaultCapabilities: ['BLANKING', 'DRAWING', 'PUNCH_FORM', 'BENDING', 'TRIMMING'],
    prismaMachineType: 'MECHANICAL_PRESS',
    requiresDie: true,
    tonnageSubstituteRule: true,
    executionMode: 'SINGLE_PART',
    defaultMaxConcurrentParts: 1,
    defaultHallName: 'سالن پرسکاری',
  },
  {
    code: 'SPOT_WELD',
    name: '۳. خط پرس جوش (نقطه، پیچ و مهره)',
    shortName: 'پرس جوش',
    description: 'بدون نیاز به قالب پرس؛ انجام نقطه‌جوش، پیچ‌جوش، مهره‌جوش و پروجکشن با تعویض سری/الکترود',
    defaultProcessType: 'SPOT_WELD',
    defaultCapabilities: ['SPOT_WELD'],
    prismaMachineType: 'SPOT_WELDER',
    requiresDie: false,
    tonnageSubstituteRule: false,
    executionMode: 'SINGLE_PART',
    defaultMaxConcurrentParts: 1,
    defaultHallName: 'سالن پرس جوش و جوشکاری',
  },
  {
    code: 'CO2_WELD',
    name: '۴. خط جوشکاری CO2',
    shortName: 'جوشکاری CO2',
    description: 'ایستگاه‌های جوشکاری دستی و رباتیک تحت گاز محافظ CO2 (بدون نیاز به قالب پرس)',
    defaultProcessType: 'CO2_WELD',
    defaultCapabilities: ['CO2_WELD'],
    prismaMachineType: 'CO2_WELDING_CELL',
    requiresDie: false,
    tonnageSubstituteRule: false,
    executionMode: 'SINGLE_PART',
    defaultMaxConcurrentParts: 1,
    defaultHallName: 'سالن جوشکاری CO2',
  },
  {
    code: 'PAINT',
    name: '۵. خط رنگ پودری (هم‌زمان چند قطعه)',
    shortName: 'خط رنگ پودری',
    description: 'برخلاف خطوط تک‌قطعه، امکان رنگ‌کاری هم‌زمان چندین قطعه مختلف روی کانوایر و آویز خط رنگ بدون تداخل',
    defaultProcessType: 'PAINT',
    defaultCapabilities: ['PAINT'],
    prismaMachineType: 'PAINT_LINE',
    requiresDie: false,
    tonnageSubstituteRule: false,
    executionMode: 'MULTI_PART_CONCURRENT',
    defaultMaxConcurrentParts: 10,
    defaultHallName: 'سالن خط رنگ پودری',
  },
  {
    code: 'ASSEMBLY',
    name: '۶. خط مونتاژ',
    shortName: 'مونتاژ',
    description: 'ایستگاه‌های مونتاژ مجموعه‌ها، پرچ‌کاری و هِمینگ',
    defaultProcessType: 'ASSEMBLY',
    defaultCapabilities: ['ASSEMBLY'],
    prismaMachineType: 'ASSEMBLY_BENCH',
    requiresDie: false,
    tonnageSubstituteRule: false,
    executionMode: 'SINGLE_PART',
    defaultMaxConcurrentParts: 1,
    defaultHallName: 'سالن مونتاژ',
  },
  {
    code: 'PACKAGING',
    name: '۷. خط بسته‌بندی و کنترل نهایی',
    shortName: 'بسته‌بندی',
    description: 'بازرسی نهایی، شمارش، لیبل‌گذاری و بسته‌بندی در پالت‌ها',
    defaultProcessType: 'ASSEMBLY',
    defaultCapabilities: ['ASSEMBLY'],
    prismaMachineType: 'ASSEMBLY_BENCH',
    requiresDie: false,
    tonnageSubstituteRule: false,
    executionMode: 'MULTI_PART_CONCURRENT',
    defaultMaxConcurrentParts: 4,
    defaultHallName: 'سالن کنترل نهایی و بسته‌بندی',
  },
];

export function getFactoryLineStandard(code: FactoryProductionLineCode): FactoryLineStandard {
  return FACTORY_PRODUCTION_LINES.find(l => l.code === code) || FACTORY_PRODUCTION_LINES[1];
}

export function isPressProcessType(processType?: string | null): boolean {
  const pt = String(processType || '').trim().toUpperCase();
  return (PRESS_PROCESS_TYPES as string[]).includes(pt);
}

export function inferFactoryLineFromMachine(machine: {
  productionLine?: FactoryProductionLineCode | string | null;
  machineType?: string | null;
  processType?: string | null;
  capabilities?: string[] | null;
  code?: string | null;
  name?: string | null;
}): FactoryProductionLineCode {
  const mt = String(machine.machineType || '').trim().toUpperCase();
  const pt = String(machine.processType || '').trim().toUpperCase();
  const text = `${machine.code || ''} ${machine.name || ''}`
    .replace(/ي/g, 'ی')
    .replace(/ك/g, 'ک')
    .toUpperCase();

  // Hardware/keyword overrides take precedence over defaulted productionLine='PRESS'
  if (mt === 'PAINT_LINE' || pt === 'PAINT' || text.includes('PNT') || text.startsWith('PA-') || text.includes('رنگ')) {
    return 'PAINT';
  }
  if (
    mt === 'SHEARING_MACHINE' ||
    pt === 'SHEARING' ||
    text.includes('SHT') ||
    text.startsWith('CU-') ||
    text.includes('گیوتین') ||
    text.includes('رول باز') ||
    text.includes('رول‌باز') ||
    text.includes('رول بر') ||
    text.includes('نواربر') ||
    text.includes('اره ') ||
    text.includes('اره آتشی') ||
    text.includes('اره نواری') ||
    text.includes('اره آب') ||
    text.includes('برش')
  ) {
    return 'SHEARING';
  }
  if (mt === 'CO2_WELDING_CELL' || pt === 'CO2_WELD' || text.includes('CO2') || text.includes('WLD-ROB') || text.startsWith('WE-CO') || text.startsWith('WE-AM') || text.includes('جوش برق')) {
    return 'CO2_WELD';
  }
  if (mt === 'SPOT_WELDER' || pt === 'SPOT_WELD' || text.includes('WLD') || text.startsWith('WE-PW') || text.includes('پرس جوش') || text.includes('پرس‌جوش') || text.includes('نقطه')) {
    return 'SPOT_WELD';
  }
  if (text.includes('PACK') || text.includes('بسته') || text.includes('پالت')) {
    return 'PACKAGING';
  }
  if (
    mt === 'ASSEMBLY_BENCH' ||
    pt === 'ASSEMBLY' ||
    text.includes('ASM') ||
    text.includes('مونتاژ') ||
    text.includes('دریل') ||
    text.includes('اسپیندل') ||
    text.includes('سنگ دیوار') ||
    text.includes('قلاویز') ||
    text.startsWith('HO-')
  ) {
    return 'ASSEMBLY';
  }

  const explicit = String(machine.productionLine || '').trim().toUpperCase();
  if (
    explicit === 'SHEARING' ||
    explicit === 'PRESS' ||
    explicit === 'SPOT_WELD' ||
    explicit === 'CO2_WELD' ||
    explicit === 'PAINT' ||
    explicit === 'ASSEMBLY' ||
    explicit === 'PACKAGING'
  ) {
    return explicit;
  }

  return 'PRESS';
}

export function isPressMachineLike(machine: {
  productionLine?: string | null;
  machineType?: string | null;
  processType?: string | null;
  tonnage?: number | null;
  tonnageCapacity?: number | null;
  code?: string | null;
  name?: string | null;
}): boolean {
  const line = inferFactoryLineFromMachine(machine);
  if (line !== 'PRESS') return false;
  const text = `${machine.code || ''} ${machine.name || ''}`
    .replace(/ي/g, 'ی')
    .replace(/ك/g, 'ک')
    .toUpperCase();
  const ton = Number(machine.tonnage ?? machine.tonnageCapacity ?? 0);
  if (
    text.includes('پرس') ||
    text.includes('برک') ||
    text.includes('پانچ') ||
    text.includes('خم') ||
    text.includes('کشش') ||
    text.includes('بلنک') ||
    text.includes('PRS') ||
    text.includes('PR-') ||
    text.includes('BRK') ||
    text.includes('PU-') ||
    ton > 0
  ) {
    return true;
  }
  return false;
}

export function isMultiPartConcurrentMachineLike(machine: {
  productionLine?: string | null;
  executionMode?: string | null;
  maxConcurrentParts?: number | null;
  machineType?: string | null;
  processType?: string | null;
  code?: string | null;
  name?: string | null;
}): boolean {
  if (machine.executionMode === 'MULTI_PART_CONCURRENT') return true;
  if (typeof machine.maxConcurrentParts === 'number' && machine.maxConcurrentParts > 1) return true;
  const line = inferFactoryLineFromMachine(machine);
  return line === 'PAINT' || line === 'PACKAGING';
}

export function getMaxConcurrentPartsForMachine(machine: {
  productionLine?: string | null;
  executionMode?: string | null;
  maxConcurrentParts?: number | null;
  machineType?: string | null;
  processType?: string | null;
  code?: string | null;
  name?: string | null;
}): number {
  if (typeof machine.maxConcurrentParts === 'number' && machine.maxConcurrentParts >= 1) {
    return Math.round(machine.maxConcurrentParts);
  }
  const line = inferFactoryLineFromMachine(machine);
  return getFactoryLineStandard(line).defaultMaxConcurrentParts;
}

export function isDbDieCompatExcluded(compat: {
  setupDifficulty?: string | null;
  notes?: string | null;
  isOptimal?: boolean | null;
}): boolean {
  const diff = String(compat.setupDifficulty || '').trim().toUpperCase();
  const notes = String(compat.notes || '').trim().toUpperCase();
  return diff === 'EXCLUDED' || notes.includes('[EXCLUDED]');
}

/**
 * Evaluates whether a press/machine is eligible for a given die using the factory's real tonnage rule:
 * - Any active press with tonnage >= die.requiredTonnage is AUTOMATICALLY eligible as a substitute
 * - UNLESS explicitly excluded by an expert (`excludedMachineCodes` / `excludedMachineIds` / DB `[EXCLUDED]`).
 */
export function evaluateDiePressEligibility(
  machine: Pick<Machine, 'id' | 'code' | 'name' | 'tonnage' | 'processType' | 'productionLine' | 'status'>,
  die: Pick<DieMold, 'requiredTonnage' | 'excludedMachineCodes' | 'excludedMachineIds'>,
): {
  eligible: boolean;
  excludedByExpert: boolean;
  insufficientTonnage: boolean;
  isHigherTonnageSubstitute: boolean;
  isExactTonnageMatch: boolean;
  reason?: string;
} {
  const isExcluded =
    (die.excludedMachineCodes || []).includes(machine.code) ||
    (die.excludedMachineIds || []).includes(machine.id);

  if (isExcluded) {
    return {
      eligible: false,
      excludedByExpert: true,
      insufficientTonnage: false,
      isHigherTonnageSubstitute: false,
      isExactTonnageMatch: false,
      reason: 'این پرس توسط کارشناس برای این قالب مستثنی (غیرمجاز) اعلام شده است.',
    };
  }

  if (!isPressMachineLike(machine)) {
    return {
      eligible: false,
      excludedByExpert: false,
      insufficientTonnage: false,
      isHigherTonnageSubstitute: false,
      isExactTonnageMatch: false,
      reason: 'این دستگاه متعلق به خط پرسکاری نیست.',
    };
  }

  const reqTon = Number(die.requiredTonnage || 0);
  const mTon = Number(machine.tonnage || 0);
  if (reqTon > 0 && mTon > 0 && mTon < reqTon) {
    return {
      eligible: false,
      excludedByExpert: false,
      insufficientTonnage: true,
      isHigherTonnageSubstitute: false,
      isExactTonnageMatch: false,
      reason: `تناژ پرس (${mTon} تن) کمتر از تناژ مورد نیاز قالب (${reqTon} تن) است.`,
    };
  }

  return {
    eligible: true,
    excludedByExpert: false,
    insufficientTonnage: false,
    isHigherTonnageSubstitute: reqTon > 0 && mTon > reqTon,
    isExactTonnageMatch: reqTon > 0 && mTon === reqTon,
  };
}
