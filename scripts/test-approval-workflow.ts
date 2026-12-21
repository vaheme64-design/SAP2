import assert from 'node:assert/strict';
import {
  __setApprovalPrismaForTests,
  ApprovalWorkflowError,
  cancelApprovalRequest,
  checkApprovalRequired,
  clearApprovalExecutorsForTests,
  createApprovalRequest,
  decideApprovalStep,
  getApprovalOverview,
  listApprovalRequests,
  listApprovalRules,
  registerApprovalExecutor,
  toggleApprovalRule,
  upsertApprovalRule,
} from '../src/server/services/approvalWorkflowService';
import type { ApprovalDocumentType } from '../src/types/approvalWorkflow';

function createInMemoryApprovalPrisma() {
  let seq = 1;
  const nextId = (prefix: string) => `${prefix}-${seq++}`;

  const rules: any[] = [];
  const requests: any[] = [];
  const steps: any[] = [];
  const sequences = new Map<string, any>();
  const audits: any[] = [];

  const matchesWhere = (row: any, where: any): boolean => {
    if (!where) return true;
    for (const [k, v] of Object.entries(where)) {
      if (v === undefined) continue;
      if (k === 'OR' && Array.isArray(v)) {
        if (!v.some(sub => matchesWhere(row, sub))) return false;
        continue;
      }
      if ((row[k] ?? null) !== (v ?? null)) return false;
    }
    return true;
  };

  const applyData = (row: any, data: any) => {
    for (const [k, v] of Object.entries(data)) {
      if (v === undefined) continue;
      if (v && typeof v === 'object' && !Array.isArray(v) && !(v instanceof Date) && 'increment' in (v as any)) {
        row[k] = Number(row[k] || 0) + Number((v as any).increment);
        continue;
      }
      row[k] = v;
    }
  };

  const hydrateRequest = (req: any) => ({
    ...req,
    rule: rules.find(r => r.id === req.ruleId) || null,
    steps: steps
      .filter(s => s.requestId === req.id)
      .sort((a, b) => a.stepNumber - b.stepNumber)
      .map(s => ({ ...s })),
  });

  const db: any = {
    state: { rules, requests, steps, audits },
    $transaction: async (fn: any) => fn(db),
    documentSequence: {
      upsert: async ({ where, update, create }: any) => {
        const existing = sequences.get(where.code);
        if (existing) {
          existing.currentValue += Number(update?.currentValue?.increment ?? 1);
          return { ...existing };
        }
        const created = { id: nextId('SEQ'), ...create };
        sequences.set(where.code, created);
        return { ...created };
      },
    },
    approvalRule: {
      findMany: async ({ where }: any) =>
        rules
          .filter(r => matchesWhere(r, where))
          .sort((a, b) => (a.priority ?? 100) - (b.priority ?? 100)),
      findUnique: async ({ where }: any) =>
        rules.find(r => (where.id ? r.id === where.id : r.code === where.code)) || null,
      create: async ({ data }: any) => {
        const row = {
          id: nextId('RULE'),
          ...data,
          createdAt: new Date(),
          updatedAt: new Date(),
        };
        rules.push(row);
        return { ...row };
      },
      update: async ({ where, data }: any) => {
        const row = rules.find(r => r.id === where.id);
        if (!row) throw new Error('Rule not found');
        applyData(row, { ...data, updatedAt: new Date() });
        return { ...row };
      },
    },
    approvalRequest: {
      findMany: async ({ where, take }: any) => {
        const filtered = requests
          .filter(r => matchesWhere(r, where))
          .sort((a, b) => b.requestedAt.getTime() - a.requestedAt.getTime())
          .map(hydrateRequest);
        return typeof take === 'number' ? filtered.slice(0, take) : filtered;
      },
      findFirst: async ({ where }: any) => {
        const row = requests.find(r => matchesWhere(r, where));
        return row ? hydrateRequest(row) : null;
      },
      findUnique: async ({ where }: any) => {
        const row = requests.find(r => (where.id ? r.id === where.id : r.requestNumber === where.requestNumber));
        return row ? hydrateRequest(row) : null;
      },
      create: async ({ data }: any) => {
        const { steps: stepCreate, ...rest } = data;
        const req = {
          id: nextId('APR'),
          ...rest,
          decidedAt: null,
          executedAt: null,
          executionResultJson: null,
          executionError: null,
        };
        requests.push(req);
        if (stepCreate?.create && Array.isArray(stepCreate.create)) {
          for (const st of stepCreate.create) {
            steps.push({
              id: nextId('STP'),
              requestId: req.id,
              approverName: null,
              approverRef: null,
              reason: null,
              decidedAt: null,
              ...st,
            });
          }
        }
        return hydrateRequest(req);
      },
      update: async ({ where, data }: any) => {
        const req = requests.find(r => r.id === where.id);
        if (!req) throw new Error('Request not found');
        applyData(req, data);
        return hydrateRequest(req);
      },
      updateMany: async ({ where, data }: any) => {
        let count = 0;
        for (const req of requests) {
          if (matchesWhere(req, where)) {
            applyData(req, data);
            count += 1;
          }
        }
        return { count };
      },
    },
    approvalStepLog: {
      update: async ({ where, data }: any) => {
        const row = steps.find(s => s.id === where.id);
        if (!row) throw new Error('Step not found');
        applyData(row, data);
        return { ...row };
      },
    },
    auditLog: {
      create: async ({ data }: any) => {
        const row = { id: nextId('AUD'), ...data };
        audits.push(row);
        return row;
      },
    },
  };

  return db;
}

async function run() {
  console.log('--- Testing Configurable Approval Workflow Engine ---');
  const db = createInMemoryApprovalPrisma();
  __setApprovalPrismaForTests(db);
  clearApprovalExecutorsForTests();

  // Test 1: Rule CRUD, toggle, and threshold evaluation
  const poRule = await upsertApprovalRule({
    code: 'PO_OVER_50M',
    documentType: 'PO_APPROVAL',
    name: 'سفارش خرید بالای ۵۰ میلیون تومان',
    minAmountToman: 50_000_000,
    requiredSteps: 2,
    priority: 10,
    stepRoles: [
      { stepNumber: 1, roleLabel: 'مدیر تدارکات' },
      { stepNumber: 2, roleLabel: 'مدیر مالی' },
    ],
  });
  const scrapRule = await upsertApprovalRule({
    code: 'SCRAP_OVER_5PCT',
    documentType: 'MO_SCRAP_OVER_NORM',
    name: 'ضایعات بالای ۵ درصد',
    minScrapPercent: 5,
    requiredSteps: 1,
    priority: 20,
    stepRoles: [{ stepNumber: 1, roleLabel: 'مدیر کیفیت' }],
  });

  assert.equal(await checkApprovalRequired({ documentType: 'PO_APPROVAL', amountToman: 40_000_000 }), null);
  const poMatch = await checkApprovalRequired({ documentType: 'PO_APPROVAL', amountToman: 55_000_000 });
  assert.ok(poMatch && poMatch.rule.code === 'PO_OVER_50M');

  assert.equal(await checkApprovalRequired({ documentType: 'MO_SCRAP_OVER_NORM', scrapPercent: 3 }), null);
  const scrapMatch = await checkApprovalRequired({ documentType: 'MO_SCRAP_OVER_NORM', scrapPercent: 7 });
  assert.ok(scrapMatch && scrapMatch.rule.code === 'SCRAP_OVER_5PCT');

  // Toggle rule off -> no match
  await toggleApprovalRule(scrapRule.id, false, 'ادمین تست');
  assert.equal(await checkApprovalRequired({ documentType: 'MO_SCRAP_OVER_NORM', scrapPercent: 7 }), null);
  await toggleApprovalRule(scrapRule.id, true, 'ادمین تست');
  assert.ok((await listApprovalRules()).length === 2);
  console.log('✅ Test 1 passed: rule CRUD, toggle, and threshold evaluation');

  // Test 2 & 3 & 4: Multi-step chain, reject reason required, CAS double-execution guard
  const executedCalls: Record<ApprovalDocumentType, number> = {
    INVENTORY_REVERSAL: 0,
    COUNT_ADJUSTMENT: 0,
    PURCHASE_REQUISITION: 0,
    PO_APPROVAL: 0,
    MO_SCRAP_OVER_NORM: 0,
  };
  for (const dt of Object.keys(executedCalls) as ApprovalDocumentType[]) {
    registerApprovalExecutor(dt, async ({ request }) => {
      executedCalls[dt] += 1;
      return { executedDocumentType: dt, requestNumber: request.requestNumber };
    });
  }

  const poReq = await createApprovalRequest({
    ruleMatch: poMatch!,
    documentType: 'PO_APPROVAL',
    targetEntityName: 'PurchaseOrder',
    targetEntityId: 'PO-NEW-1',
    summaryTitle: 'سفارش خرید ۵۵ میلیون تومانی',
    payloadJson: { poInput: { supplierId: 'SUP-1' } },
    requesterName: 'کارشناس خرید',
  });
  assert.equal(poReq.status, 'PENDING');
  assert.equal(poReq.currentStep, 1);
  assert.equal(poReq.totalSteps, 2);

  // Step 1 APPROVED -> stays PENDING at step 2, executor NOT called
  const step1Res = await decideApprovalStep(poReq.id, {
    decision: 'APPROVED',
    actorName: 'مدیر تدارکات',
    reason: 'بررسی قیمت انجام شد',
    expectedVersion: poReq.version,
  });
  assert.equal(step1Res.executed, false);
  assert.equal(step1Res.request.status, 'PENDING');
  assert.equal(step1Res.request.currentStep, 2);
  assert.equal(executedCalls.PO_APPROVAL, 0);
  console.log('✅ Test 2 passed: intermediate step keeps request PENDING and does not execute action');

  // Version conflict guard
  await assert.rejects(
    () =>
      decideApprovalStep(poReq.id, {
        decision: 'APPROVED',
        actorName: 'کاربر هم‌زمان',
        expectedVersion: poReq.version, // stale!
      }),
    (err: any) => err instanceof ApprovalWorkflowError && err.code === 'APPROVAL_VERSION_CONFLICT',
  );

  // Step 2 APPROVED -> executes atomically once
  const step2Res = await decideApprovalStep(poReq.id, {
    decision: 'APPROVED',
    actorName: 'مدیر مالی',
    reason: 'تخصیص بودجه تایید شد',
    expectedVersion: step1Res.request.version,
  });
  assert.equal(step2Res.executed, true);
  assert.equal(step2Res.request.status, 'EXECUTED');
  assert.equal(executedCalls.PO_APPROVAL, 1);

  // Double-execution guard
  await assert.rejects(
    () =>
      decideApprovalStep(poReq.id, {
        decision: 'APPROVED',
        actorName: 'مدیر مالی',
      }),
    (err: any) => err instanceof ApprovalWorkflowError && err.code === 'APPROVAL_ALREADY_EXECUTED',
  );
  assert.equal(executedCalls.PO_APPROVAL, 1);
  console.log('✅ Test 3 passed: final approval executes atomically once with CAS & double-execution guards');

  // Rejection requires reason
  const rejRule = await upsertApprovalRule({
    code: 'REV_ALWAYS',
    documentType: 'INVENTORY_REVERSAL',
    name: 'ابطال سند انبار',
    alwaysRequire: true,
    requiredSteps: 1,
  });
  const revMatch = await checkApprovalRequired({ documentType: 'INVENTORY_REVERSAL' });
  assert.ok(revMatch && revMatch.rule.id === rejRule.id);

  const rejReq = await createApprovalRequest({
    ruleMatch: revMatch!,
    documentType: 'INVENTORY_REVERSAL',
    targetEntityName: 'InventoryDocument',
    targetEntityId: 'DOC-99',
    summaryTitle: 'درخواست ابطال سند DOC-99',
    payloadJson: { targetDocumentId: 'DOC-99' },
    requesterName: 'انباردار',
  });

  await assert.rejects(
    () =>
      decideApprovalStep(rejReq.id, {
        decision: 'REJECTED',
        reason: '   ',
        actorName: 'مدیر انبار',
      }),
    (err: any) => err instanceof ApprovalWorkflowError && err.code === 'APPROVAL_REJECT_REASON_REQUIRED',
  );

  const rejectedRes = await decideApprovalStep(rejReq.id, {
    decision: 'REJECTED',
    reason: 'مغایرت مستندات با رسید فیزیکی',
    actorName: 'مدیر انبار',
  });
  assert.equal(rejectedRes.executed, false);
  assert.equal(rejectedRes.request.status, 'REJECTED');
  assert.equal(executedCalls.INVENTORY_REVERSAL, 0);
  console.log('✅ Test 4 passed: rejection mandates reason and never executes action');

  // Test 5: Remaining 4 document types execute cleanly + cancel test + overview KPIs
  const remaining: ApprovalDocumentType[] = [
    'INVENTORY_REVERSAL',
    'COUNT_ADJUSTMENT',
    'PURCHASE_REQUISITION',
    'MO_SCRAP_OVER_NORM',
  ];
  for (const dt of remaining) {
    await upsertApprovalRule({
      code: `RULE_${dt}`,
      documentType: dt,
      name: `قانون ${dt}`,
      alwaysRequire: true,
      requiredSteps: 1,
      priority: 1,
    });
    const m = await checkApprovalRequired({ documentType: dt });
    assert.ok(m, `Expected rule match for ${dt}`);
    const r = await createApprovalRequest({
      ruleMatch: m!,
      documentType: dt,
      targetEntityName: dt,
      targetEntityId: `ENT-${dt}`,
      summaryTitle: `تست ${dt}`,
      payloadJson: {},
      requesterName: 'کاربر تست',
    });
    const dec = await decideApprovalStep(r.id, { decision: 'APPROVED', actorName: 'تاییدکننده تست' });
    assert.equal(dec.executed, true);
    assert.equal(dec.request.status, 'EXECUTED');
    assert.equal(executedCalls[dt], 1);
  }

  // Cancel test
  const cMatch = await checkApprovalRequired({ documentType: 'COUNT_ADJUSTMENT' });
  const cReq = await createApprovalRequest({
    ruleMatch: cMatch!,
    documentType: 'COUNT_ADJUSTMENT',
    targetEntityName: 'CycleCountEntry',
    targetEntityId: 'CC-1',
    summaryTitle: 'درخواست لغوشدنی',
    payloadJson: {},
    requesterName: 'کاربر تست',
  });
  const cancelled = await cancelApprovalRequest(cReq.id, 'کاربر تست', 'انصراف');
  assert.equal(cancelled.status, 'CANCELLED');

  const ov = await getApprovalOverview();
  assert.equal(ov.pendingCount, 0);
  assert.equal(ov.executedCount, 5);
  assert.equal(ov.rejectedCount, 1);
  assert.equal(ov.cancelledCount, 1);
  assert.ok((await listApprovalRequests()).length === 7);
  assert.ok(db.state.audits.length > 0, 'Audit logs must be written for approval lifecycle');
  console.log('✅ Test 5 passed: all 5 document types execute cleanly, cancel & overview KPIs accurate');

  assert.ok(poRule.id);
  clearApprovalExecutorsForTests();
  __setApprovalPrismaForTests(null);
  console.log('ALL APPROVAL WORKFLOW TESTS PASSED');
}

run().catch(err => {
  clearApprovalExecutorsForTests();
  __setApprovalPrismaForTests(null);
  console.error('❌ Test failed:', err);
  process.exit(1);
});
