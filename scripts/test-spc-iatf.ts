import assert from 'node:assert/strict';
import {
  __setGaugePrismaForTests,
  GaugeCalibrationError,
} from '../src/server/services/gaugeCalibrationService';
import {
  __setSpcPrismaForTests,
  computeSpcAnalysis,
  recordSpcMeasurementSample,
} from '../src/server/services/spcEngine';
import type { SpcCharacteristicDto } from '../src/types/qualityIatf';

const charDto: SpcCharacteristicDto = {
  id: 'char-1',
  code: 'SPC-BORE-10',
  name: 'قطر سوراخ براکت',
  partId: 'part-1',
  partCode: 'BRK-10',
  partName: 'براکت',
  machineId: null,
  machineCode: null,
  machineName: null,
  stationName: 'پرس ۴۰۰ تن',
  unit: 'mm',
  nominal: 10,
  usl: 10.2,
  lsl: 9.8,
  subgroupSize: 5,
  isCritical: true,
  notes: null,
  active: true,
  sampleCount: 0,
};

async function run() {
  // 1. Insufficient data (<2 subgroups) returns null Cp/Cpk (never fabricated!)
  const single = computeSpcAnalysis(charDto, [
    { sampleId: 's1', subgroupNumber: 1, values: [10.0, 10.02, 9.98, 10.01, 9.99], measuredAt: '2026-01-01T08:00:00Z' },
  ]);
  assert.equal(single.insufficientData, true);
  assert.equal(single.cp, null);
  assert.equal(single.cpk, null);
  assert.equal(single.uclX, null);
  assert.equal(single.capabilityStatus, 'INSUFFICIENT_DATA');

  // 2. Textbook exact X-bar/R & Cp/Cpk calculation (n = 5: A2=0.577, D3=0, D4=2.114, d2=2.326)
  const subgroups = [
    { sampleId: 's1', subgroupNumber: 1, values: [10.00, 10.02, 9.98, 10.01, 9.99], measuredAt: '2026-01-01T08:00:00Z' }, // mean=10.00, R=0.04
    { sampleId: 's2', subgroupNumber: 2, values: [10.01, 10.03, 9.99, 10.00, 10.02], measuredAt: '2026-01-01T09:00:00Z' }, // mean=10.01, R=0.04
    { sampleId: 's3', subgroupNumber: 3, values: [9.98, 10.00, 9.97, 10.01, 9.99], measuredAt: '2026-01-01T10:00:00Z' },  // mean=9.99,  R=0.04
    { sampleId: 's4', subgroupNumber: 4, values: [10.00, 10.02, 9.98, 10.02, 9.98], measuredAt: '2026-01-01T11:00:00Z' }, // mean=10.00, R=0.04
  ];
  const res = computeSpcAnalysis(charDto, subgroups);
  assert.equal(res.insufficientData, false);
  assert.equal(res.constants.A2, 0.577);
  assert.equal(res.constants.D3, 0);
  assert.equal(res.constants.D4, 2.114);
  assert.equal(res.constants.d2, 2.326);
  assert.equal(res.xDoubleBar, 10);
  assert.equal(res.rBar, 0.04);
  assert.ok(Math.abs((res.uclX ?? 0) - (10 + 0.577 * 0.04)) < 0.0005);
  assert.ok(Math.abs((res.lclX ?? 0) - (10 - 0.577 * 0.04)) < 0.0005);
  assert.ok(Math.abs((res.uclR ?? 0) - (2.114 * 0.04)) < 0.0005);
  assert.equal(res.lclR, 0);

  const expectedSigmaWithin = 0.04 / 2.326;
  const expectedCp = (10.2 - 9.8) / (6 * expectedSigmaWithin); // ~3.8767
  assert.ok(Math.abs((res.cp ?? 0) - expectedCp) < 0.005);
  assert.ok(Math.abs((res.cpk ?? 0) - expectedCp) < 0.005);
  assert.equal(res.capabilityStatus, 'CAPABLE');
  assert.equal(res.violations.length, 0);

  // 3. Detect out-of-control point (Rule 1) + 7-point upward trend (Rule 5)
  const oocSubgroups = [10.00, 10.01, 10.02, 10.03, 10.04, 10.05, 10.06, 10.35].map((center, idx) => ({
    sampleId: `o-${idx + 1}`,
    subgroupNumber: idx + 1,
    values: [center - 0.01, center, center + 0.01, center, center],
    measuredAt: `2026-01-0${idx + 1}T08:00:00Z`,
  }));
  const oocRes = computeSpcAnalysis(charDto, oocSubgroups);
  assert.ok(oocRes.violations.some(v => v.ruleCode === 'WE_RULE_1_OOC'));
  assert.ok(oocRes.violations.some(v => v.ruleCode === 'WE_RULE_5_7_TREND'));

  // 4. Block SPC sample when selected gauge is EXPIRED
  const expiredGauge = {
    id: 'g-exp',
    assetCode: 'MIC-EXP',
    name: 'میکرومتر منقضی',
    active: true,
    status: 'EXPIRED',
    nextCalibrationDueAt: new Date(Date.now() - 5 * 86_400_000),
  };
  const mockDb: any = {
    spcCharacteristic: {
      findUnique: async () => ({
        ...charDto,
        part: { partNumber: 'BRK-10', name: 'براکت' },
        machine: null,
        samples: [],
      }),
    },
    measuringGauge: {
      findFirst: async ({ where }: any) => {
        const ref = where?.OR?.find((c: any) => c.id)?.id;
        return ref === expiredGauge.id || ref === expiredGauge.assetCode ? expiredGauge : null;
      },
    },
    spcMeasurementSample: {
      findFirst: async () => null,
      create: async () => {
        throw new Error('Should not be called when gauge is EXPIRED');
      },
    },
  };
  __setSpcPrismaForTests(mockDb);
  __setGaugePrismaForTests(mockDb);
  try {
    await assert.rejects(
      () =>
        recordSpcMeasurementSample({
          characteristicId: 'char-1',
          values: [10, 10, 10, 10, 10],
          gaugeId: 'g-exp',
          operatorName: 'اپراتور تست',
        }),
      (err: unknown) => err instanceof GaugeCalibrationError && err.code === 'GAUGE_EXPIRED',
    );
  } finally {
    __setSpcPrismaForTests(null);
    __setGaugePrismaForTests(null);
  }

  console.log('test-spc-iatf: 4/4 checks PASSED');
}

run().catch(err => {
  console.error(err);
  process.exit(1);
});
