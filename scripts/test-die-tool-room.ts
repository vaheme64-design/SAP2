import assert from 'node:assert/strict';
import {
  __setDieToolRoomPrismaForTests,
  DieToolRoomError,
  getDieToolRoomOverview,
  mountDieOnMachine,
  recordDieSharpeningService,
  submitPostServiceInspection,
  unmountDieFromMachine,
} from '../src/server/services/dieToolRoomService';

function matchesWhere(row: any, where: any): boolean {
  if (!where) return true;
  for (const [k, v] of Object.entries(where)) {
    if (k === 'OR' && Array.isArray(v)) {
      if (!v.some((sub: any) => matchesWhere(row, sub))) return false;
      continue;
    }
    if (v && typeof v === 'object' && !Array.isArray(v) && 'in' in v) {
      if (!(v as any).in.includes(row[k])) return false;
      continue;
    }
    if (v === undefined) continue;
    if ((row[k] ?? null) !== (v ?? null)) return false;
  }
  return true;
}

function createDieMockPrisma() {
  const parts = [{ id: 'p-1', partNumber: 'BRKT-101', name: 'براکت اصلی' }];
  const machines: any[] = [
    { id: 'm-ok', code: 'PRS-400', name: 'پرس ۴۰۰ تن', tonnageCapacity: 400, active: true },
    { id: 'm-small', code: 'PRS-100', name: 'پرس ۱۰۰ تن', tonnageCapacity: 100, active: true },
    { id: 'm-unlisted', code: 'PRS-600', name: 'پرس ۶۰۰ تن غیرمجاز', tonnageCapacity: 600, active: true },
  ];
  const dies: any[] = [
    {
      id: 'd-1',
      code: 'DIE-101',
      name: 'قالب بلنک براکت',
      partId: 'p-1',
      tonnageRequired: 250,
      status: 'READY',
      currentStrokes: 20000,
      lastMaintenanceStrokes: 0,
      strokesBetweenSharpening: 25000,
      totalStrokeTarget: 200000,
      active: true,
    },
    {
      id: 'd-2',
      code: 'DIE-102',
      name: 'قالب خم براکت',
      partId: 'p-1',
      tonnageRequired: 200,
      status: 'READY',
      currentStrokes: 5000,
      lastMaintenanceStrokes: 0,
      strokesBetweenSharpening: 25000,
      totalStrokeTarget: 200000,
      active: true,
    },
  ];
  const compats: any[] = [
    { machineId: 'm-ok', dieId: 'd-1', isOptimal: true, adapterPlateRequired: true, adapterPlateCode: 'ADP-12', clampingType: 'HYDRAULIC' },
    { machineId: 'm-small', dieId: 'd-1', isOptimal: false, adapterPlateRequired: false },
    { machineId: 'm-ok', dieId: 'd-2', isOptimal: true, adapterPlateRequired: false },
  ];
  const mountLogs: any[] = [];
  const serviceLogs: any[] = [];
  const maintenanceRequests: any[] = [];
  const audits: any[] = [];

  const hydrateMount = (m: any) => ({
    ...m,
    die: dies.find(d => d.id === m.dieId),
    machine: machines.find(x => x.id === m.machineId),
  });

  const db: any = {
    $transaction: async (fn: any) => fn(db),
    die: {
      findUnique: async ({ where }: any) => dies.find(d => d.id === where.id) || null,
      findMany: async ({ where }: any) =>
        dies
          .filter(d => matchesWhere(d, where))
          .map(d => ({
            ...d,
            part: parts.find(p => p.id === d.partId),
            machineCompatibilities: compats
              .filter(c => c.dieId === d.id)
              .map(c => ({ ...c, machine: machines.find(x => x.id === c.machineId) })),
          })),
      update: async ({ where, data }: any) => {
        const d = dies.find(x => x.id === where.id);
        Object.assign(d, data);
        return d;
      },
    },
    machine: {
      findUnique: async ({ where }: any) => machines.find(m => m.id === where.id) || null,
    },
    machineDieCompatibility: {
      findUnique: async ({ where }: any) => {
        const key = where.machineId_dieId;
        return compats.find(c => c.machineId === key.machineId && c.dieId === key.dieId) || null;
      },
    },
    dieMountLog: {
      findFirst: async ({ where }: any) => {
        const found = mountLogs.find(m => matchesWhere(m, where));
        return found ? hydrateMount(found) : null;
      },
      findMany: async () => [...mountLogs].reverse().map(hydrateMount),
      create: async ({ data }: any) => {
        const rec = { id: `ml-${mountLogs.length + 1}`, ...data };
        mountLogs.push(rec);
        return hydrateMount(rec);
      },
      update: async ({ where, data }: any) => {
        const rec = mountLogs.find(m => m.id === where.id);
        Object.assign(rec, data);
        return hydrateMount(rec);
      },
    },
    diePmServiceLog: {
      findUnique: async ({ where }: any) => serviceLogs.find(s => s.id === where.id) || null,
      findFirst: async ({ where }: any) => [...serviceLogs].reverse().find(s => matchesWhere(s, where)) || null,
      findMany: async () => [...serviceLogs].reverse(),
      create: async ({ data }: any) => {
        const rec = { id: `sl-${serviceLogs.length + 1}`, ...data };
        serviceLogs.push(rec);
        return rec;
      },
      update: async ({ where, data }: any) => {
        const rec = serviceLogs.find(s => s.id === where.id);
        Object.assign(rec, data);
        return rec;
      },
    },
    maintenanceRequest: {
      findFirst: async ({ where }: any) => maintenanceRequests.find(r => matchesWhere(r, where)) || null,
      findMany: async ({ where }: any) => maintenanceRequests.filter(r => matchesWhere(r, where)),
      create: async ({ data }: any) => {
        const rec = { id: `mr-${maintenanceRequests.length + 1}`, reportedAt: new Date(), ...data };
        maintenanceRequests.push(rec);
        return rec;
      },
      update: async ({ where, data }: any) => {
        const rec = maintenanceRequests.find(r => r.id === where.id);
        Object.assign(rec, data);
        return rec;
      },
    },
    auditLog: {
      create: async ({ data }: any) => {
        audits.push(data);
        return data;
      },
    },
    _debug: { dies, mountLogs, serviceLogs, maintenanceRequests, audits },
  };
  return db;
}

async function run() {
  const mock = createDieMockPrisma();
  __setDieToolRoomPrismaForTests(mock);
  try {
    // 1. Block incompatible machine
    await assert.rejects(
      () => mountDieOnMachine({ dieId: 'd-1', machineId: 'm-unlisted', installerName: 'علی نصاب' }),
      (err: unknown) => err instanceof DieToolRoomError && err.code === 'MACHINE_DIE_INCOMPATIBLE',
    );

    // 2. Block under-tonnage press even if listed in compatibility matrix
    await assert.rejects(
      () => mountDieOnMachine({ dieId: 'd-1', machineId: 'm-small', installerName: 'علی نصاب' }),
      (err: unknown) => err instanceof DieToolRoomError && err.code === 'MACHINE_TONNAGE_INSUFFICIENT',
    );

    // 3. Valid mount succeeds and moves Die to ON_MACHINE
    const mount1 = await mountDieOnMachine({
      dieId: 'd-1',
      machineId: 'm-ok',
      installerName: 'علی نصاب',
    });
    assert.equal(mount1.status, 'MOUNTED');
    assert.equal(mount1.compatibilityVerified, true);
    assert.equal(mount1.adapterPlateUsed, true);
    assert.equal(mock._debug.dies.find((d: any) => d.id === 'd-1').status, 'ON_MACHINE');

    // 4. Block mounting second die onto occupied press
    await assert.rejects(
      () => mountDieOnMachine({ dieId: 'd-2', machineId: 'm-ok', installerName: 'علی نصاب' }),
      (err: unknown) => err instanceof DieToolRoomError && err.code === 'MACHINE_ALREADY_OCCUPIED',
    );

    // 5. Unmount at sharpening threshold (25500 >= 25000) triggers SERVICE_DUE + MaintenanceRequest
    const unmountRes = await unmountDieFromMachine(mount1.id, {
      unmountedByName: 'رضا اپراتور',
      strokesAtUnmount: 25500,
    });
    assert.equal(unmountRes.mountLog.strokesProduced, 5500);
    assert.equal(unmountRes.serviceDueTriggered, true);
    assert.ok(unmountRes.maintenanceRequestNumber);
    assert.equal(mock._debug.dies.find((d: any) => d.id === 'd-1').status, 'SERVICE_DUE');
    assert.equal(mock._debug.maintenanceRequests.length, 1);

    // 6. Block re-mounting a SERVICE_DUE die
    await assert.rejects(
      () => mountDieOnMachine({ dieId: 'd-1', machineId: 'm-ok', installerName: 'علی نصاب' }),
      (err: unknown) => err instanceof DieToolRoomError && err.code === 'DIE_NOT_READY',
    );

    // 7. Record sharpening service → status becomes CALIBRATION (NOT READY!)
    const svc = await recordDieSharpeningService({
      dieId: 'd-1',
      serviceType: 'SHARPENING',
      performedBy: 'مهندس قالب‌ساز',
      notes: 'سنگ‌زنی سنبه و ماتریس انجام شد',
    });
    assert.equal(svc.strokesAtService, 25500);
    assert.equal(svc.nextLimitStrokes, 50500);
    assert.equal(mock._debug.dies.find((d: any) => d.id === 'd-1').status, 'CALIBRATION');

    // Still cannot mount while awaiting post-service QC inspection
    await assert.rejects(
      () => mountDieOnMachine({ dieId: 'd-1', machineId: 'm-ok', installerName: 'علی نصاب' }),
      (err: unknown) => err instanceof DieToolRoomError && err.code === 'DIE_NOT_READY',
    );

    // 8. Failed post-service dimensional sample keeps die blocked in MAINTENANCE
    const failQc = await submitPostServiceInspection({
      dieId: 'd-1',
      serviceLogId: svc.id,
      inspectorName: 'بازرس QC',
      measurements: [
        { dimensionLabel: 'عرض برش', nominalMm: 120, toleranceMm: 0.1, measuredMm: 120.35 },
      ],
    });
    assert.equal(failQc.passed, false);
    assert.equal(failQc.nextDieStatus, 'MAINTENANCE');
    assert.equal(mock._debug.dies.find((d: any) => d.id === 'd-1').status, 'MAINTENANCE');

    // 9. Passing post-service dimensional inspection returns die to READY & verifies MaintenanceRequest
    const passQc = await submitPostServiceInspection({
      dieId: 'd-1',
      serviceLogId: svc.id,
      inspectorName: 'بازرس QC',
      measurements: [
        { dimensionLabel: 'عرض برش', nominalMm: 120, toleranceMm: 0.1, measuredMm: 120.04 },
        { dimensionLabel: 'قطر سوراخ', nominalMm: 12, toleranceMm: 0.05, measuredMm: 11.98 },
      ],
    });
    assert.equal(passQc.passed, true);
    assert.equal(passQc.nextDieStatus, 'READY');
    assert.equal(mock._debug.dies.find((d: any) => d.id === 'd-1').status, 'READY');
    assert.equal(mock._debug.maintenanceRequests[0].status, 'VERIFIED');

    const overview = await getDieToolRoomOverview();
    assert.equal(overview.summary.readyCount, 2);

    console.log('test-die-tool-room: 9/9 checks PASSED');
  } finally {
    __setDieToolRoomPrismaForTests(null);
  }
}

run().catch(err => {
  console.error(err);
  process.exit(1);
});
