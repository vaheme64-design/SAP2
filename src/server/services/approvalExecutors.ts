import { registerApprovalExecutor } from './approvalWorkflowService';
import { submitCycleCount } from './advancedPlanningInventoryService';
import { approvePurchaseRequisition } from './purchaseRequisitionService';
import { createPurchaseOrder } from './procurementService';
import { postWipProductionDb } from './productionWipService';

export interface ApprovalExecutorContext {
  executeInventoryReversal: (payload: {
    targetDocumentId: string;
    targetDocumentNumber?: string;
    reason: string;
    reversalDisposition?: string;
    actorName: string;
    actorRef?: string;
    idempotencyKey?: string;
  }) => Promise<Record<string, unknown>>;
  invalidateAllApiReadCache: () => void;
}

/**
 * Registers atomic executors for all 5 configurable approval workflow document types.
 * Each executor runs ONLY after the final ApprovalStepLog is marked APPROVED via CAS guard.
 */
export function registerAllApprovalExecutors(ctx: ApprovalExecutorContext): void {
  registerApprovalExecutor('INVENTORY_REVERSAL', async ({ request, actorName, actorRef }) => {
    const p = request.payloadJson || {};
    const res = await ctx.executeInventoryReversal({
      targetDocumentId: String(p.targetDocumentId || request.targetEntityId),
      targetDocumentNumber: String(p.targetDocumentNumber || request.targetDocumentNumber || ''),
      reason: String(p.reason || request.summaryDescription || 'ابطال تاییدشده از کارتابل تایید'),
      reversalDisposition: typeof p.reversalDisposition === 'string' ? p.reversalDisposition : undefined,
      actorName: String(p.requesterName || actorName),
      actorRef: String(p.requesterRef || actorRef || 'USR-ADMIN'),
      idempotencyKey: typeof p.idempotencyKey === 'string' ? p.idempotencyKey : `APR-REV-${request.id}`,
    });
    ctx.invalidateAllApiReadCache();
    return res;
  });

  registerApprovalExecutor('COUNT_ADJUSTMENT', async ({ request }) => {
    const p = request.payloadJson as any;
    const entry = await submitCycleCount({
      partId: String(p.partId),
      partNumber: p.partNumber ? String(p.partNumber) : undefined,
      partName: p.partName ? String(p.partName) : undefined,
      warehouseId: p.warehouseId ? String(p.warehouseId) : undefined,
      actorUserId: p.actorUserId ? String(p.actorUserId) : undefined,
      abcClass: p.abcClass === 'A' || p.abcClass === 'B' || p.abcClass === 'C' ? p.abcClass : 'B',
      systemQty: p.systemQty != null ? Number(p.systemQty) : undefined,
      countedQty: Number(p.countedQty),
      reasonCode: p.reasonCode,
      countedBy: String(p.countedBy || request.requesterName),
      notes: p.notes ? `${String(p.notes)} [تاییدشده: ${request.requestNumber}]` : `[تاییدشده: ${request.requestNumber}]`,
    });
    ctx.invalidateAllApiReadCache();
    return {
      cycleCountId: entry.id,
      adjustmentDocNumber: entry.adjustmentDocNumber,
      scrapDocNumber: entry.scrapDocNumber,
      varianceQty: entry.varianceQty,
    };
  });

  registerApprovalExecutor('PURCHASE_REQUISITION', async ({ request }) => {
    const p = request.payloadJson as any;
    const prKey = String(p.prKey || request.targetEntityId);
    const updatedPr = await approvePurchaseRequisition(
      prKey,
      p.body || {},
      p.actor || {
        userId: request.requesterRef || 'USR-APPROVAL',
        userName: request.requesterName || 'مدیر تدارکات',
        role: 'ADMIN',
      },
    );
    ctx.invalidateAllApiReadCache();
    return {
      prId: updatedPr.id,
      prNumber: updatedPr.prNumber,
      status: updatedPr.status,
    };
  });

  registerApprovalExecutor('PO_APPROVAL', async ({ request }) => {
    const p = request.payloadJson as any;
    const createdPo = await createPurchaseOrder({
      ...(p.poInput || {}),
      idempotencyKey: p.poInput?.idempotencyKey || `APR-PO-${request.id}`,
    });
    ctx.invalidateAllApiReadCache();
    return {
      poId: createdPo.id,
      poNumber: createdPo.poNumber,
      grandTotalToman: createdPo.grandTotalToman,
      status: createdPo.status,
    };
  });

  registerApprovalExecutor('MO_SCRAP_OVER_NORM', async ({ request }) => {
    const p = request.payloadJson as any;
    const posted = await postWipProductionDb({
      ...(p.wipInput || {}),
      idempotencyKey: p.wipInput?.idempotencyKey || `APR-WIP-${request.id}`,
    });
    ctx.invalidateAllApiReadCache();
    return {
      reportId: posted.report?.id,
      reportNumber: posted.report?.reportNumber,
      duplicate: posted.duplicate,
    };
  });
}
