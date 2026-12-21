import assert from 'node:assert/strict';
import {
  __setQualityIatfPrismaForTests,
  createEightDReport,
  updateEightDReport,
  upsertQualityDossier,
} from '../src/server/services/qualityIatfService';

async function run() {
  const ncrs = [
    {
      id: 'ncr-1',
      ncrNumber: 'NCR-2026-0001',
      title: 'ترک کشش روی گوشه براکت',
      description: 'مشاهده ترک طولی ۲ میلی‌متری در ۱۰ قطعه',
      containmentAction: 'قرنطینه ۱۵۰ قطعه در انبار ضایعات موقت',
      rootCause: '',
      correctiveAction: '',
      partCode: 'BRK-206',
      partName: 'براکت اصلی',
      defectLabelFa: 'ترک کشش',
      severity: 'CRITICAL',
    },
  ];
  const parts = [{ id: 'p-1', partNumber: 'BRK-206', name: 'براکت اصلی' }];
  const eightDs: any[] = [];
  const dossiers: any[] = [];

  const mockDb: any = {
    qualityNonconformance: {
      findFirst: async ({ where }: any) =>
        ncrs.find(n => where.OR.some((c: any) => c.id === n.id || c.ncrNumber === n.ncrNumber)) || null,
    },
    qualityEightDReport: {
      findFirst: async ({ where }: any) =>
        eightDs.find(r => where.OR.some((c: any) => c.id === r.id || c.reportNumber === r.reportNumber)) || null,
      create: async ({ data }: any) => {
        const rec = { id: `8d-${eightDs.length + 1}`, createdAt: new Date(), updatedAt: new Date(), ...data };
        eightDs.push(rec);
        return { ...rec, nonconformance: ncrs[0] };
      },
      update: async ({ where, data }: any) => {
        const rec = eightDs.find(r => r.id === where.id);
        Object.assign(rec, data, { updatedAt: new Date() });
        return { ...rec, nonconformance: ncrs[0] };
      },
    },
    part: {
      findFirst: async ({ where }: any) =>
        parts.find(p => where.OR.some((c: any) => c.id === p.id || c.partNumber === p.partNumber)) || null,
    },
    partQualityEngineeringDossier: {
      upsert: async ({ where, update, create }: any) => {
        let rec = dossiers.find(d => d.partId === where.partId);
        if (rec) {
          Object.assign(rec, update, { updatedAt: new Date() });
        } else {
          rec = { id: `dos-${dossiers.length + 1}`, createdAt: new Date(), updatedAt: new Date(), ...create };
          dossiers.push(rec);
        }
        return { ...rec, part: parts[0] };
      },
    },
  };

  __setQualityIatfPrismaForTests(mockDb);
  try {
    // 1. Create 8D report linked to NCR (auto-copies D2 & D3)
    const created = await createEightDReport({
      nonconformanceId: 'ncr-1',
      createdBy: 'مدیر کیفیت',
    });
    assert.ok(created.reportNumber.startsWith('8D-'));
    assert.equal(created.ncrNumber, 'NCR-2026-0001');
    assert.equal(created.d2ProblemDescription, ncrs[0].description);
    assert.equal(created.d3ContainmentAction, ncrs[0].containmentAction);
    assert.equal(created.completenessPercent, 25); // D2 + D3 = 2/8

    // 2. Complete all 8 steps & close → 100% completeness + closedAt timestamp
    const updated = await updateEightDReport(created.id, {
      status: 'CLOSED',
      d1Team: [{ name: 'علی رضایی', role: 'رهبر تیم', department: 'تضمین کیفیت' }],
      d4RootCauseAnalysis: 'لقی بیش از حد ماتریس در لبه کشش',
      d5PermanentCorrectiveAction: 'بازسنگ‌زنی و تنظیم فیلر قالب',
      d6ImplementationValidation: 'تولید ۵۰۰ قطعه بدون ترک با Cpk=1.52',
      d7PreventiveStandardization: 'بروزرسانی Control Plan و PFMEA',
      d8TeamRecognitionClosure: 'تقدیر از تیم و بستن رسمی گزارش',
      updatedBy: 'مدیر کیفیت',
    });
    assert.equal(updated.completenessPercent, 100);
    assert.equal(updated.status, 'CLOSED');
    assert.ok(updated.closedAt);

    // 3. Upsert PPAP/PFMEA dossier → server computes exact RPN = S*O*D & maxRpn
    const dossier = await upsertQualityDossier('p-1', {
      customerName: 'ساپکو',
      ppapLevel: 3,
      ppapStatus: 'SUBMITTED',
      pswNumber: 'PSW-1405-01',
      controlPlanStatus: 'APPROVED',
      pfmeaItems: [
        {
          processStep: 'کشش عمیق',
          failureMode: 'ترک گوشه',
          severity: 8,
          occurrence: 4,
          detection: 5,
          rpn: 1, // deliberately stale client value — server must override!
        },
        {
          processStep: 'سوراخ‌کاری',
          failureMode: 'پلیسه جزئی',
          severity: 4,
          occurrence: 3,
          detection: 2,
          rpn: 999,
        },
      ],
      updatedBy: 'مهندس کیفیت',
    });
    assert.equal(dossier.pfmeaItems[0].rpn, 160);
    assert.equal(dossier.pfmeaItems[1].rpn, 24);
    assert.equal(dossier.maxRpn, 160);
    assert.equal(dossier.highRiskCount, 1);
    assert.equal(dossier.documentsChecklist.length, 18);

    console.log('test-8d-ppap-dossier: 3/3 checks PASSED');
  } finally {
    __setQualityIatfPrismaForTests(null);
  }
}

run().catch(err => {
  console.error(err);
  process.exit(1);
});
