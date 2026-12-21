import assert from 'node:assert/strict';
import {
  __setGaugePrismaForTests,
  GaugeCalibrationError,
  assertGaugeUsableForMeasurement,
  deriveGaugeStatus,
  listGaugeCalibrationAlerts,
  recordGaugeCalibration,
} from '../src/server/services/gaugeCalibrationService';
import { createQualityInspection } from '../src/server/qualityManagementService';

async function run() {
  const now = new Date();
  const daysFromNow = (d: number) => new Date(now.getTime() + d * 86_400_000);

  // 1. Status derivation checks
  assert.equal(deriveGaugeStatus('CALIBRATED', daysFromNow(60), now).status, 'CALIBRATED');
  assert.equal(deriveGaugeStatus('CALIBRATED', daysFromNow(7), now).status, 'DUE_SOON');
  assert.equal(deriveGaugeStatus('CALIBRATED', daysFromNow(-3), now).status, 'EXPIRED');
  assert.equal(deriveGaugeStatus('OUT_OF_SERVICE', daysFromNow(90), now).status, 'OUT_OF_SERVICE');

  // 2. Mock Prisma for gauge lock, alerts, and calibration recovery
  const gauges: any[] = [
    {
      id: 'g-ok',
      assetCode: 'CAL-01',
      name: 'کولیس دیجیتال سالم',
      gaugeType: 'CALIPER',
      calibrationCycleDays: 180,
      lastCalibratedAt: daysFromNow(-30),
      nextCalibrationDueAt: daysFromNow(150),
      status: 'CALIBRATED',
      active: true,
    },
    {
      id: 'g-due',
      assetCode: 'MIC-02',
      name: 'میکرومتر نزدیک سررسید',
      gaugeType: 'MICROMETER',
      calibrationCycleDays: 180,
      lastCalibratedAt: daysFromNow(-175),
      nextCalibrationDueAt: daysFromNow(5),
      status: 'DUE_SOON',
      active: true,
    },
    {
      id: 'g-exp',
      assetCode: 'FIX-03',
      name: 'فیکسچر کنترلی منقضی',
      gaugeType: 'CHECKING_FIXTURE',
      calibrationCycleDays: 180,
      lastCalibratedAt: daysFromNow(-200),
      nextCalibrationDueAt: daysFromNow(-20),
      status: 'EXPIRED',
      active: true,
    },
    {
      id: 'g-oos',
      assetCode: 'CMM-04',
      name: 'دستگاه CMM خارج از سرویس',
      gaugeType: 'CMM',
      calibrationCycleDays: 365,
      lastCalibratedAt: daysFromNow(-20),
      nextCalibrationDueAt: daysFromNow(345),
      status: 'OUT_OF_SERVICE',
      active: true,
    },
  ];
  const calRecords: any[] = [];

  const mockDb: any = {
    $transaction: async (fn: any) => fn(mockDb),
    measuringGauge: {
      findFirst: async ({ where }: any) => {
        if (!where?.OR) return null;
        return (
          gauges.find(
            g =>
              (where.active === undefined || g.active === where.active) &&
              where.OR.some((c: any) => (c.id && g.id === c.id) || (c.assetCode && g.assetCode === c.assetCode)),
          ) || null
        );
      },
      findMany: async () => gauges,
      update: async ({ where, data }: any) => {
        const g = gauges.find(x => x.id === where.id);
        Object.assign(g, data);
        return { ...g, calibrationRecords: calRecords.filter(r => r.gaugeId === g.id) };
      },
    },
    gaugeCalibrationRecord: {
      create: async ({ data }: any) => {
        const rec = { id: `cr-${calRecords.length + 1}`, createdAt: new Date(), ...data };
        calRecords.push(rec);
        return rec;
      },
    },
  };

  __setGaugePrismaForTests(mockDb);
  try {
    // Valid gauge passes
    const ok = await assertGaugeUsableForMeasurement('g-ok');
    assert.equal(ok?.assetCode, 'CAL-01');

    // Due-soon gauge still usable
    const due = await assertGaugeUsableForMeasurement('g-due');
    assert.equal(due?.status, 'DUE_SOON');

    // Expired gauge blocked with clear error
    await assert.rejects(
      () => assertGaugeUsableForMeasurement('g-exp'),
      (err: unknown) => err instanceof GaugeCalibrationError && err.code === 'GAUGE_EXPIRED' && err.statusCode === 409,
    );

    // Out-of-service gauge blocked
    await assert.rejects(
      () => assertGaugeUsableForMeasurement('g-oos'),
      (err: unknown) => err instanceof GaugeCalibrationError && err.code === 'GAUGE_OUT_OF_SERVICE' && err.statusCode === 409,
    );

    // QualityInspection hard lock on expired gauge
    const qiResult = await createQualityInspection(
      {
        inspectionType: 'INCOMING_MATERIAL',
        partId: 'part-1',
        inspectedQty: 10,
        gaugeId: 'g-exp',
        user: { uid: 'u-1', displayName: 'بازرس تست' },
      },
      {
        parts: [],
        balances: [],
        coils: [],
        warehouses: [],
        manufacturingOrders: [],
        documents: [],
        transactions: [],
        postDocument: async () => ({ ok: true }),
      } as any,
    );
    assert.equal(qiResult.ok, false);
    assert.equal(qiResult.statusCode, 409);
    assert.ok(qiResult.error?.includes('منقضی'));

    // Exception center alerts emit EXPIRED (CRITICAL) and DUE_SOON (HIGH)
    const alerts = await listGaugeCalibrationAlerts();
    assert.equal(alerts.length, 2);
    assert.ok(alerts.some(a => a.assetCode === 'FIX-03' && a.severity === 'CRITICAL'));
    assert.ok(alerts.some(a => a.assetCode === 'MIC-02' && a.severity === 'HIGH'));

    // Recording new PASS calibration restores expired gauge to CALIBRATED and clears alert
    const calRes = await recordGaugeCalibration('g-exp', {
      certificateNumber: 'CERT-1405-99',
      labName: 'آزمایشگاه استاندارد تهران',
      calibratedAt: now.toISOString(),
      measurementError: 0.004,
      result: 'PASS',
      performedBy: 'کارشناس کالیبراسیون',
    });
    assert.equal(calRes.gauge.status, 'CALIBRATED');
    const usableAgain = await assertGaugeUsableForMeasurement('g-exp');
    assert.equal(usableAgain?.status, 'CALIBRATED');
    const alertsAfter = await listGaugeCalibrationAlerts();
    assert.equal(alertsAfter.length, 1);

    console.log('test-gauge-calibration-lock: 7/7 checks PASSED');
  } finally {
    __setGaugePrismaForTests(null);
  }
}

run().catch(err => {
  console.error(err);
  process.exit(1);
});
