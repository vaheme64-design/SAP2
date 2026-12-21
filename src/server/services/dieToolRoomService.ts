import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { getPrismaClient } from '../db/prisma';
import type {
  DieCompatibleMachineDto,
  DieLifecycleStatus,
  DieMountLogDto,
  DieToolRoomItemDto,
  DieToolRoomOverviewDto,
  DieToolRoomServiceLogDto,
  PostServiceMeasurementItem,
} from '../../types/dieToolRoom';

export class DieToolRoomError extends Error {
  readonly code: string;
  readonly statusCode: number;

  constructor(code: string, statusCode: number, message: string) {
    super(message);
    this.name = 'DieToolRoomError';
    this.code = code;
    this.statusCode = statusCode;
  }
}

let testPrismaOverride: any = null;

export function __setDieToolRoomPrismaForTests(client: any | null): void {
  testPrismaOverride = client;
}

function getDb(): any {
  return testPrismaOverride || getPrismaClient();
}

const toNumber = (val: unknown): number => {
  const n = Number(val ?? 0);
  return Number.isFinite(n) ? n : 0;
};

const toIso = (val: unknown): string => {
  if (val instanceof Date) return Number.isNaN(val.getTime()) ? new Date().toISOString() : val.toISOString();
  if (typeof val === 'string' && val.trim()) return val;
  return new Date().toISOString();
};

const toIsoOrNull = (val: unknown): string | null => {
  if (val === null || val === undefined) return null;
  return toIso(val);
};

export const MountDieSchema = z.object({
  dieId: z.string().trim().min(1, 'انتخاب قالب الزامی است.'),
  machineId: z.string().trim().min(1, 'انتخاب پرس مقصد الزامی است.'),
  installerName: z.string().trim().min(2, 'نام نصاب قالب الزامی است.').max(120),
  adapterPlateUsed: z.boolean().optional(),
  notes: z.string().trim().max(500).optional(),
});

export const UnmountDieSchema = z.object({
  unmountedByName: z.string().trim().min(2, 'نام فرد بازکننده قالب الزامی است.').max(120),
  strokesAtUnmount: z.number().int().min(0, 'تعداد ضرب انتهای نصب نمی‌تواند منفی باشد.'),
  notes: z.string().trim().max(500).optional(),
});

export const RecordDieServiceSchema = z.object({
  dieId: z.string().trim().min(1, 'انتخاب قالب الزامی است.'),
  maintenanceRequestId: z.string().trim().optional().nullable(),
  serviceType: z.enum(['SHARPENING', 'OVERHAUL', 'CLEANING', 'INSPECTION']).optional().default('SHARPENING'),
  performedBy: z.string().trim().min(2, 'نام تکنسین قالب‌ساز الزامی است.').max(120),
  notes: z.string().trim().max(600).optional(),
});

export const PostServiceMeasurementSchema = z.object({
  dimensionLabel: z.string().trim().min(1, 'عنوان بعد الزامی است.').max(120),
  nominalMm: z.number(),
  toleranceMm: z.number().min(0),
  measuredMm: z.number(),
});

export const PostServiceInspectionSchema = z.object({
  dieId: z.string().trim().min(1, 'انتخاب قالب الزامی است.'),
  serviceLogId: z.string().trim().optional(),
  inspectorName: z.string().trim().min(2, 'نام بازرس کنترل کیفیت الزامی است.').max(120),
  measurements: z.array(PostServiceMeasurementSchema).min(1, 'ثبت حداقل یک اندازه‌گیری نمونه پس از سرویس الزامی است.'),
  notes: z.string().trim().max(600).optional(),
});

function mapMountLog(row: any): DieMountLogDto {
  return {
    id: String(row.id),
    mountNumber: String(row.mountNumber),
    dieId: String(row.dieId),
    dieCode: String(row.die?.code || ''),
    dieName: String(row.die?.name || ''),
    machineId: String(row.machineId),
    machineCode: String(row.machine?.code || ''),
    machineName: String(row.machine?.name || ''),
    installerName: String(row.installerName),
    unmountedByName: row.unmountedByName ? String(row.unmountedByName) : null,
    mountedAt: toIso(row.mountedAt),
    unmountedAt: toIsoOrNull(row.unmountedAt),
    strokesAtMount: Number(row.strokesAtMount || 0),
    strokesAtUnmount: row.strokesAtUnmount != null ? Number(row.strokesAtUnmount) : null,
    strokesProduced: Number(row.strokesProduced || 0),
    adapterPlateUsed: Boolean(row.adapterPlateUsed),
    clampingType: row.clampingType ? String(row.clampingType) : null,
    compatibilityVerified: Boolean(row.compatibilityVerified),
    compatibilityNotes: row.compatibilityNotes ? String(row.compatibilityNotes) : null,
    status: row.status === 'MOUNTED' ? 'MOUNTED' : 'UNMOUNTED',
    notes: row.notes ? String(row.notes) : null,
  };
}

function mapServiceLog(row: any): DieToolRoomServiceLogDto {
  const rawMeasurements = Array.isArray(row.postServiceMeasurementsJson)
    ? row.postServiceMeasurementsJson
    : [];
  const postServiceMeasurements: PostServiceMeasurementItem[] = rawMeasurements.map((m: any) => ({
    dimensionLabel: String(m.dimensionLabel || ''),
    nominalMm: toNumber(m.nominalMm),
    toleranceMm: toNumber(m.toleranceMm),
    measuredMm: toNumber(m.measuredMm),
    ok: Boolean(m.ok),
  }));

  return {
    id: String(row.id),
    dieId: row.dieId ? String(row.dieId) : null,
    dieCode: String(row.dieCode || ''),
    dieName: String(row.dieName || ''),
    maintenanceRequestId: row.maintenanceRequestId ? String(row.maintenanceRequestId) : null,
    serviceType: String(row.serviceType || 'SHARPENING'),
    strokesAtService: Number(row.strokesAtService || 0),
    nextLimitStrokes: Number(row.nextLimitStrokes || 0),
    performedBy: String(row.performedBy || ''),
    postServiceInspectionPassed:
      row.postServiceInspectionPassed === null || row.postServiceInspectionPassed === undefined
        ? null
        : Boolean(row.postServiceInspectionPassed),
    postServiceInspectorName: row.postServiceInspectorName ? String(row.postServiceInspectorName) : null,
    postServiceInspectedAt: toIsoOrNull(row.postServiceInspectedAt),
    postServiceMeasurements,
    notes: row.notes ? String(row.notes) : null,
    performedAt: toIso(row.performedAt),
  };
}

async function ensureDieServiceMaintenanceRequestInTx(
  tx: any,
  die: any,
  strokesSinceService: number,
  reportedBy: string,
): Promise<{ id: string; requestNumber: string } | null> {
  if (typeof tx.maintenanceRequest?.findFirst !== 'function' || typeof tx.maintenanceRequest?.create !== 'function') {
    return null;
  }
  const existingOpen = await tx.maintenanceRequest.findFirst({
    where: {
      dieId: die.id,
      status: { in: ['OPEN', 'ASSIGNED', 'IN_PROGRESS', 'WAITING_SPARE'] },
    },
  });
  if (existingOpen) {
    return { id: existingOpen.id, requestNumber: existingOpen.requestNumber };
  }
  const requestNumber = `MNT-DIE-${new Date().getFullYear()}-${randomUUID().slice(0, 5).toUpperCase()}`;
  const created = await tx.maintenanceRequest.create({
    data: {
      requestNumber,
      title: `سرویس و تیزکاری دوره‌ای قالب ${die.code} (${strokesSinceService.toLocaleString('en-US')} ضرب)`,
      assetType: 'DIE',
      dieId: die.id,
      assetCode: die.code,
      assetName: die.name,
      priority: 'HIGH',
      status: 'OPEN',
      reportedBy,
      failureCategory: 'DIE_SHARPENING_PM',
      rootCause: `رسیدن تعداد ضرب پس از آخرین سرویس (${strokesSinceService}) به آستانه تیزکاری (${die.strokesBetweenSharpening}).`,
    },
  });
  return { id: created.id, requestNumber: created.requestNumber };
}

/**
 * Mounts a Die onto a Press Machine after enforcing strict `MachineDieCompatibility`
 * and tonnage checks. Blocks mounting if Die is `SERVICE_DUE`, `MAINTENANCE`, `CALIBRATION`,
 * `RETIRED`, or already mounted.
 */
export async function mountDieOnMachine(rawInput: unknown): Promise<DieMountLogDto> {
  const parsed = MountDieSchema.safeParse(rawInput);
  if (!parsed.success) {
    throw new DieToolRoomError(
      'DIE_MOUNT_VALIDATION_ERROR',
      422,
      parsed.error.issues[0]?.message || 'اطلاعات نصب قالب نامعتبر است.',
    );
  }
  const input = parsed.data;
  const prisma = getDb();
  const now = new Date();

  const run = async (tx: any): Promise<DieMountLogDto> => {
    const [die, machine] = await Promise.all([
      tx.die.findUnique({ where: { id: input.dieId } }),
      tx.machine.findUnique({ where: { id: input.machineId } }),
    ]);

    if (!die || !die.active) {
      throw new DieToolRoomError('DIE_NOT_FOUND', 404, 'قالب مورد نظر یافت نشد یا غیرفعال است.');
    }
    if (!machine || !machine.active) {
      throw new DieToolRoomError('MACHINE_NOT_FOUND', 404, 'پرس مقصد یافت نشد یا غیرفعال است.');
    }

    if (die.status !== 'READY') {
      const reasonMap: Record<string, string> = {
        ON_MACHINE: 'این قالب هم‌اکنون روی یک پرس دیگر نصب است.',
        SERVICE_DUE: 'این قالب به حد نصاب تیزکاری رسیده و تا پایان سرویس و بازبینی ابعادی مجاز به نصب نیست.',
        MAINTENANCE: 'این قالب در کارگاه قالب‌سازی در حال تعمیر/تیزکاری است.',
        CALIBRATION: 'این قالب منتظر ثبت فرم بازبینی ابعادی پس از سرویس است.',
        RETIRED: 'این قالب از رده خارج شده است.',
      };
      throw new DieToolRoomError(
        'DIE_NOT_READY',
        409,
        reasonMap[die.status] || `وضعیت قالب (${die.status}) اجازه نصب روی پرس را نمی‌دهد.`,
      );
    }

    // Strict MachineDieCompatibility lock
    const compat = await tx.machineDieCompatibility.findUnique({
      where: {
        machineId_dieId: {
          machineId: machine.id,
          dieId: die.id,
        },
      },
    });
    if (!compat) {
      throw new DieToolRoomError(
        'MACHINE_DIE_INCOMPATIBLE',
        409,
        `نصب قالب «${die.code}» روی پرس «${machine.code}» مجاز نیست: سازگاری در ماتریس MachineDieCompatibility تعریف نشده است.`,
      );
    }

    // Verify press tonnage capacity covers die tonnage requirement
    const dieTonnage = toNumber(die.tonnageRequired);
    const machineTonnage = machine.tonnageCapacity != null ? toNumber(machine.tonnageCapacity) : null;
    if (machineTonnage !== null && machineTonnage > 0 && dieTonnage > machineTonnage) {
      throw new DieToolRoomError(
        'MACHINE_TONNAGE_INSUFFICIENT',
        409,
        `تناژ پرس «${machine.code}» (${machineTonnage} تن) کمتر از تناژ مورد نیاز قالب «${die.code}» (${dieTonnage} تن) است.`,
      );
    }

    // Guard against double-mounting another die on the same press
    const occupiedMount = await tx.dieMountLog.findFirst({
      where: { machineId: machine.id, status: 'MOUNTED' },
      include: { die: true },
    });
    if (occupiedMount) {
      throw new DieToolRoomError(
        'MACHINE_ALREADY_OCCUPIED',
        409,
        `پرس «${machine.code}» هم‌اکنون درگیر قالب «${occupiedMount.die?.code || occupiedMount.dieId}» است.`,
      );
    }

    const mountNumber = `MNT-${now.getFullYear()}-${randomUUID().slice(0, 6).toUpperCase()}`;
    const created = await tx.dieMountLog.create({
      data: {
        mountNumber,
        dieId: die.id,
        machineId: machine.id,
        installerName: input.installerName,
        mountedAt: now,
        strokesAtMount: Number(die.currentStrokes || 0),
        strokesProduced: 0,
        adapterPlateUsed: input.adapterPlateUsed ?? Boolean(compat.adapterPlateRequired),
        clampingType: compat.clampingType || null,
        compatibilityVerified: true,
        compatibilityNotes: compat.notes || (compat.adapterPlateRequired ? `نیاز به صفحه واسط ${compat.adapterPlateCode || ''}` : 'سازگاری تایید شده'),
        status: 'MOUNTED',
        notes: input.notes || null,
      },
      include: { die: true, machine: true },
    });

    await tx.die.update({
      where: { id: die.id },
      data: { status: 'ON_MACHINE' },
    });

    if (typeof tx.auditLog?.create === 'function') {
      await tx.auditLog.create({
        data: {
          action: 'DIE_MOUNTED',
          entityName: 'DieMountLog',
          entityId: created.id,
          newValues: {
            mountNumber,
            dieCode: die.code,
            machineCode: machine.code,
            installerName: input.installerName,
            strokesAtMount: Number(die.currentStrokes || 0),
          },
        },
      });
    }

    return mapMountLog(created);
  };

  if (typeof prisma.$transaction === 'function') {
    return prisma.$transaction(run, { isolationLevel: 'Serializable', maxWait: 10000, timeout: 15000 });
  }
  return run(prisma);
}

/**
 * Unmounts an active Die from its Press, records end strokes and strokesProduced,
 * updates `Die.currentStrokes`, and automatically flags `SERVICE_DUE` + opens a
 * `MaintenanceRequest` when `currentStrokes - lastMaintenanceStrokes >= strokesBetweenSharpening`.
 */
export async function unmountDieFromMachine(
  mountLogId: string,
  rawInput: unknown,
): Promise<{ mountLog: DieMountLogDto; serviceDueTriggered: boolean; maintenanceRequestNumber: string | null }> {
  const parsed = UnmountDieSchema.safeParse(rawInput);
  if (!parsed.success) {
    throw new DieToolRoomError(
      'DIE_UNMOUNT_VALIDATION_ERROR',
      422,
      parsed.error.issues[0]?.message || 'اطلاعات بازکردن قالب نامعتبر است.',
    );
  }
  const input = parsed.data;
  const prisma = getDb();
  const now = new Date();

  const run = async (tx: any) => {
    const mount = await tx.dieMountLog.findFirst({
      where: { OR: [{ id: mountLogId }, { mountNumber: mountLogId }] },
      include: { die: true, machine: true },
    });
    if (!mount) {
      throw new DieToolRoomError('MOUNT_LOG_NOT_FOUND', 404, 'سابقه نصب قالب یافت نشد.');
    }
    if (mount.status !== 'MOUNTED') {
      throw new DieToolRoomError('DIE_ALREADY_UNMOUNTED', 409, 'این قالب قبلاً از پرس باز شده است.');
    }
    if (input.strokesAtUnmount < Number(mount.strokesAtMount || 0)) {
      throw new DieToolRoomError(
        'INVALID_END_STROKES',
        400,
        `تعداد ضرب انتهای نصب (${input.strokesAtUnmount}) نمی‌تواند کمتر از تعداد ضرب ابتدای نصب (${mount.strokesAtMount}) باشد.`,
      );
    }

    const strokesProduced = input.strokesAtUnmount - Number(mount.strokesAtMount || 0);
    const updatedMount = await tx.dieMountLog.update({
      where: { id: mount.id },
      data: {
        unmountedByName: input.unmountedByName,
        unmountedAt: now,
        strokesAtUnmount: input.strokesAtUnmount,
        strokesProduced,
        status: 'UNMOUNTED',
        notes: input.notes || mount.notes || null,
      },
      include: { die: true, machine: true },
    });

    const die = mount.die;
    const nextCurrentStrokes = Math.max(Number(die.currentStrokes || 0), input.strokesAtUnmount);
    const strokesSinceService = nextCurrentStrokes - Number(die.lastMaintenanceStrokes || 0);
    const sharpeningInterval = Math.max(1, Number(die.strokesBetweenSharpening || 25000));
    const serviceDueTriggered = strokesSinceService >= sharpeningInterval;

    const nextDieStatus: DieLifecycleStatus = serviceDueTriggered ? 'SERVICE_DUE' : 'READY';
    await tx.die.update({
      where: { id: die.id },
      data: {
        currentStrokes: nextCurrentStrokes,
        status: nextDieStatus,
      },
    });

    let maintenanceRequestNumber: string | null = null;
    if (serviceDueTriggered) {
      const mnt = await ensureDieServiceMaintenanceRequestInTx(
        tx,
        { ...die, currentStrokes: nextCurrentStrokes },
        strokesSinceService,
        input.unmountedByName,
      );
      maintenanceRequestNumber = mnt?.requestNumber || null;
    }

    if (typeof tx.auditLog?.create === 'function') {
      await tx.auditLog.create({
        data: {
          action: serviceDueTriggered ? 'DIE_SERVICE_DUE_TRIGGERED' : 'DIE_UNMOUNTED',
          entityName: 'DieMountLog',
          entityId: updatedMount.id,
          newValues: {
            mountNumber: updatedMount.mountNumber,
            dieCode: die.code,
            machineCode: mount.machine?.code || '',
            strokesProduced,
            nextCurrentStrokes,
            strokesSinceService,
            nextDieStatus,
            maintenanceRequestNumber,
          },
        },
      });
    }

    return {
      mountLog: mapMountLog(updatedMount),
      serviceDueTriggered,
      maintenanceRequestNumber,
    };
  };

  if (typeof prisma.$transaction === 'function') {
    return prisma.$transaction(run, { isolationLevel: 'Serializable', maxWait: 10000, timeout: 15000 });
  }
  return run(prisma);
}

/**
 * Scans all active dies and promotes any `READY` die that crossed its sharpening stroke threshold
 * (`currentStrokes - lastMaintenanceStrokes >= strokesBetweenSharpening`) to `SERVICE_DUE`
 * and ensures an open `MaintenanceRequest` exists.
 */
export async function checkAndTriggerDieServiceAlerts(): Promise<Array<{ dieCode: string; maintenanceRequestNumber: string | null }>> {
  const prisma = getDb();
  const dies = await prisma.die.findMany({ where: { active: true } });
  const triggered: Array<{ dieCode: string; maintenanceRequestNumber: string | null }> = [];

  for (const die of dies || []) {
    const strokesSinceService = Number(die.currentStrokes || 0) - Number(die.lastMaintenanceStrokes || 0);
    const interval = Math.max(1, Number(die.strokesBetweenSharpening || 25000));
    if (strokesSinceService >= interval && die.status === 'READY') {
      await prisma.die.update({
        where: { id: die.id },
        data: { status: 'SERVICE_DUE' },
      });
      const mnt = await ensureDieServiceMaintenanceRequestInTx(prisma, die, strokesSinceService, 'سیستم پایش عمر قالب');
      triggered.push({ dieCode: die.code, maintenanceRequestNumber: mnt?.requestNumber || null });
    }
  }
  return triggered;
}

/**
 * Records sharpening / overhaul service performed in the Tool Room.
 * Moves the Die into `CALIBRATION` (awaiting post-service dimensional inspection)
 * and updates `lastMaintenanceStrokes = currentStrokes` — does NOT return to `READY`
 * until dimensional inspection passes!
 */
export async function recordDieSharpeningService(
  rawInput: unknown,
): Promise<DieToolRoomServiceLogDto> {
  const parsed = RecordDieServiceSchema.safeParse(rawInput);
  if (!parsed.success) {
    throw new DieToolRoomError(
      'DIE_SERVICE_VALIDATION_ERROR',
      422,
      parsed.error.issues[0]?.message || 'اطلاعات سرویس قالب نامعتبر است.',
    );
  }
  const input = parsed.data;
  const prisma = getDb();
  const now = new Date();

  const run = async (tx: any): Promise<DieToolRoomServiceLogDto> => {
    const die = await tx.die.findUnique({ where: { id: input.dieId } });
    if (!die) {
      throw new DieToolRoomError('DIE_NOT_FOUND', 404, 'قالب مورد نظر یافت نشد.');
    }
    if (die.status === 'ON_MACHINE') {
      throw new DieToolRoomError(
        'DIE_CURRENTLY_MOUNTED',
        409,
        'ابتدا قالب را از روی پرس باز کنید سپس سرویس تیزکاری را ثبت نمایید.',
      );
    }

    const strokesAtService = Number(die.currentStrokes || 0);
    const nextLimitStrokes = strokesAtService + Math.max(1, Number(die.strokesBetweenSharpening || 25000));

    let maintenanceRequestId = input.maintenanceRequestId || null;
    if (!maintenanceRequestId && typeof tx.maintenanceRequest?.findFirst === 'function') {
      const openReq = await tx.maintenanceRequest.findFirst({
        where: {
          dieId: die.id,
          status: { in: ['OPEN', 'ASSIGNED', 'IN_PROGRESS', 'WAITING_SPARE'] },
        },
      });
      if (openReq) maintenanceRequestId = openReq.id;
    }

    const log = await tx.diePmServiceLog.create({
      data: {
        dieId: die.id,
        dieCode: die.code,
        dieName: die.name,
        maintenanceRequestId,
        serviceType: input.serviceType,
        strokesAtService,
        nextLimitStrokes,
        performedBy: input.performedBy,
        postServiceInspectionPassed: null,
        notes: input.notes || null,
        performedAt: now,
      },
    });

    await tx.die.update({
      where: { id: die.id },
      data: {
        lastMaintenanceStrokes: strokesAtService,
        status: 'CALIBRATION',
      },
    });

    if (maintenanceRequestId && typeof tx.maintenanceRequest?.update === 'function') {
      await tx.maintenanceRequest.update({
        where: { id: maintenanceRequestId },
        data: {
          status: 'COMPLETED',
          completedAt: now,
          actionTaken: input.notes || `انجام سرویس ${input.serviceType} توسط ${input.performedBy} (منتظر بازبینی ابعادی نمونه)`,
        },
      });
    }

    if (typeof tx.auditLog?.create === 'function') {
      await tx.auditLog.create({
        data: {
          action: 'DIE_SERVICE_COMPLETED_AWAITING_QC',
          entityName: 'DiePmServiceLog',
          entityId: log.id,
          newValues: {
            dieCode: die.code,
            serviceType: input.serviceType,
            strokesAtService,
            nextLimitStrokes,
            performedBy: input.performedBy,
            nextDieStatus: 'CALIBRATION',
          },
        },
      });
    }

    return mapServiceLog(log);
  };

  if (typeof prisma.$transaction === 'function') {
    return prisma.$transaction(run, { isolationLevel: 'Serializable', maxWait: 10000, timeout: 15000 });
  }
  return run(prisma);
}

/**
 * Records post-service dimensional sample inspection.
 * Returns Die to `READY` (and marks linked MaintenanceRequest `VERIFIED`) ONLY when
 * every sample measurement lies within `nominal ± tolerance`.
 */
export async function submitPostServiceInspection(
  rawInput: unknown,
): Promise<{ serviceLog: DieToolRoomServiceLogDto; passed: boolean; nextDieStatus: DieLifecycleStatus }> {
  const parsed = PostServiceInspectionSchema.safeParse(rawInput);
  if (!parsed.success) {
    throw new DieToolRoomError(
      'POST_SERVICE_INSPECTION_INVALID',
      422,
      parsed.error.issues[0]?.message || 'اطلاعات بازبینی ابعادی نامعتبر است.',
    );
  }
  const input = parsed.data;
  const prisma = getDb();
  const now = new Date();

  const evaluated: PostServiceMeasurementItem[] = input.measurements.map(m => {
    const ok = Math.abs(m.measuredMm - m.nominalMm) <= m.toleranceMm + 1e-6;
    return {
      dimensionLabel: m.dimensionLabel,
      nominalMm: m.nominalMm,
      toleranceMm: m.toleranceMm,
      measuredMm: m.measuredMm,
      ok,
    };
  });
  const passed = evaluated.every(m => m.ok);
  const nextDieStatus: DieLifecycleStatus = passed ? 'READY' : 'MAINTENANCE';

  const run = async (tx: any) => {
    const die = await tx.die.findUnique({ where: { id: input.dieId } });
    if (!die) {
      throw new DieToolRoomError('DIE_NOT_FOUND', 404, 'قالب مورد نظر یافت نشد.');
    }

    let targetLog = input.serviceLogId
      ? await tx.diePmServiceLog.findUnique({ where: { id: input.serviceLogId } })
      : await tx.diePmServiceLog.findFirst({
          where: { dieId: die.id },
          orderBy: { performedAt: 'desc' },
        });
    if (!targetLog) {
      targetLog = await tx.diePmServiceLog.create({
        data: {
          dieId: die.id,
          dieCode: die.code,
          dieName: die.name,
          serviceType: 'INSPECTION',
          strokesAtService: Number(die.currentStrokes || 0),
          nextLimitStrokes: Number(die.currentStrokes || 0) + Number(die.strokesBetweenSharpening || 25000),
          performedBy: input.inspectorName,
          performedAt: now,
        },
      });
    }

    const updatedLog = await tx.diePmServiceLog.update({
      where: { id: targetLog.id },
      data: {
        postServiceInspectionPassed: passed,
        postServiceInspectorName: input.inspectorName,
        postServiceInspectedAt: now,
        postServiceMeasurementsJson: evaluated,
        notes: input.notes || targetLog.notes || null,
      },
    });

    await tx.die.update({
      where: { id: die.id },
      data: { status: nextDieStatus },
    });

    if (updatedLog.maintenanceRequestId && typeof tx.maintenanceRequest?.update === 'function') {
      await tx.maintenanceRequest.update({
        where: { id: updatedLog.maintenanceRequestId },
        data: { status: passed ? 'VERIFIED' : 'IN_PROGRESS' },
      });
    }

    if (typeof tx.auditLog?.create === 'function') {
      await tx.auditLog.create({
        data: {
          action: passed ? 'DIE_POST_SERVICE_INSPECTION_PASSED' : 'DIE_POST_SERVICE_INSPECTION_FAILED',
          entityName: 'DiePmServiceLog',
          entityId: updatedLog.id,
          newValues: {
            dieCode: die.code,
            inspectorName: input.inspectorName,
            passed,
            nextDieStatus,
            measurementsCount: evaluated.length,
          },
        },
      });
    }

    return {
      serviceLog: mapServiceLog(updatedLog),
      passed,
      nextDieStatus,
    };
  };

  if (typeof prisma.$transaction === 'function') {
    return prisma.$transaction(run, { isolationLevel: 'Serializable', maxWait: 10000, timeout: 15000 });
  }
  return run(prisma);
}

/**
 * Loads full Die Tool Room lifecycle overview including sharpening stroke status,
 * active mounts, compatibility lists, open maintenance requests, and recent logs.
 */
export async function getDieToolRoomOverview(): Promise<DieToolRoomOverviewDto> {
  const prisma = getDb();
  const [dies, mountLogs, serviceLogs, mntRequests] = await Promise.all([
    prisma.die.findMany({
      where: { active: true },
      include: {
        part: true,
        machineCompatibilities: {
          include: { machine: true },
        },
      },
      orderBy: [{ code: 'asc' }],
    }),
    typeof prisma.dieMountLog?.findMany === 'function'
      ? prisma.dieMountLog.findMany({
          include: { die: true, machine: true },
          orderBy: { mountedAt: 'desc' },
          take: 50,
        })
      : Promise.resolve([]),
    typeof prisma.diePmServiceLog?.findMany === 'function'
      ? prisma.diePmServiceLog.findMany({
          orderBy: { performedAt: 'desc' },
          take: 50,
        })
      : Promise.resolve([]),
    typeof prisma.maintenanceRequest?.findMany === 'function'
      ? prisma.maintenanceRequest.findMany({
          where: {
            assetType: 'DIE',
            status: { in: ['OPEN', 'ASSIGNED', 'IN_PROGRESS', 'WAITING_SPARE', 'COMPLETED'] },
          },
          orderBy: { reportedAt: 'desc' },
        })
      : Promise.resolve([]),
  ]);

  const mappedMounts = (mountLogs || []).map(mapMountLog);
  const mappedServices = (serviceLogs || []).map(mapServiceLog);

  const items: DieToolRoomItemDto[] = (dies || []).map((die: any) => {
    const currentStrokes = Number(die.currentStrokes || 0);
    const lastMaintenanceStrokes = Number(die.lastMaintenanceStrokes || 0);
    const strokesBetweenSharpening = Math.max(1, Number(die.strokesBetweenSharpening || 25000));
    const strokesSinceService = Math.max(0, currentStrokes - lastMaintenanceStrokes);
    const remainingUntilSharpening = Math.max(0, strokesBetweenSharpening - strokesSinceService);
    const sharpeningUsagePercent = Math.min(
      999,
      Math.round((strokesSinceService / strokesBetweenSharpening) * 1000) / 10,
    );
    const serviceDue =
      die.status === 'SERVICE_DUE' || strokesSinceService >= strokesBetweenSharpening;

    const activeMount = mappedMounts.find((m: DieMountLogDto) => m.dieId === die.id && m.status === 'MOUNTED') || null;
    const latestServiceLog = mappedServices.find((s: DieToolRoomServiceLogDto) => s.dieId === die.id) || null;
    const openMnt = (mntRequests || []).find((r: any) => r.dieId === die.id) || null;

    const dieTonnage = toNumber(die.tonnageRequired);
    const compatibleMachines: DieCompatibleMachineDto[] = (die.machineCompatibilities || []).map((c: any) => {
      const mTonnage = c.machine?.tonnageCapacity != null ? toNumber(c.machine.tonnageCapacity) : null;
      return {
        machineId: c.machineId,
        machineCode: c.machine?.code || '',
        machineName: c.machine?.name || '',
        tonnageCapacity: mTonnage,
        isOptimal: Boolean(c.isOptimal),
        adapterPlateRequired: Boolean(c.adapterPlateRequired),
        adapterPlateCode: c.adapterPlateCode || null,
        clampingType: c.clampingType || null,
        setupDifficulty: c.setupDifficulty || null,
        tonnageSufficient: mTonnage === null || mTonnage <= 0 || mTonnage >= dieTonnage,
      };
    });

    return {
      id: die.id,
      code: die.code,
      name: die.name,
      partId: die.partId,
      partCode: die.part?.partNumber || '',
      partName: die.part?.name || '',
      dieFamily: die.dieFamily || null,
      tonnageRequired: dieTonnage,
      status: die.status as DieLifecycleStatus,
      storageLocation: die.storageLocation || null,
      currentStrokes,
      lastMaintenanceStrokes,
      strokesBetweenSharpening,
      totalStrokeTarget: Number(die.totalStrokeTarget || 200000),
      strokesSinceService,
      remainingUntilSharpening,
      sharpeningUsagePercent,
      serviceDue,
      activeMount,
      latestServiceLog,
      compatibleMachines,
      openMaintenanceRequestId: openMnt?.id || null,
      openMaintenanceRequestNumber: openMnt?.requestNumber || null,
    };
  });

  return {
    summary: {
      totalDies: items.length,
      readyCount: items.filter(d => d.status === 'READY').length,
      onMachineCount: items.filter(d => d.status === 'ON_MACHINE').length,
      serviceDueCount: items.filter(d => d.status === 'SERVICE_DUE').length,
      inMaintenanceCount: items.filter(d => d.status === 'MAINTENANCE').length,
      awaitingInspectionCount: items.filter(d => d.status === 'CALIBRATION').length,
    },
    dies: items,
    recentMounts: mappedMounts,
    recentServices: mappedServices,
  };
}
