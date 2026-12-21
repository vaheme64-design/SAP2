import express, { Request, Response } from 'express';
import crypto from 'node:crypto';
import { getPrismaClient, isDatabaseUrlConfigured } from '../db/prisma';
import {
  ProcurementError,
  applySupplierLeadTimeToMrpParts,
  awardRfqAndCreatePo,
  cancelPurchaseOrder,
  createPurchaseOrder,
  createRfq,
  createSupplier,
  createVendorInvoiceAndMatch,
  deleteSupplierPartCatalog,
  getProcurementOverview,
  getPurchaseOrderById,
  getRealSupplierScorecards,
  listPurchaseOrders,
  listRfqs,
  listSupplierPartCatalog,
  listSuppliers,
  listVendorInvoices,
  submitRfqVendorQuote,
  updateSupplier,
  updateVendorInvoicePaymentStatus,
  upsertSupplierPartCatalog,
} from '../services/procurementService';
import { clearAdvancedPlanningControlCache } from '../services/advancedPlanningInventoryService';
import {
  checkApprovalRequired,
  createApprovalRequest,
} from '../services/approvalWorkflowService';
import type { InventoryDocument, InventoryDocumentLine, UnitOfMeasure } from '../../types/inventory';
import type { PurchaseOrderStatus, SupplierCategory, SupplierStatus } from '../../types/procurement';

const VALID_SUPPLIER_STATUSES = new Set<string>(['ACTIVE', 'SUSPENDED', 'BLACKLISTED']);
const VALID_SUPPLIER_CATEGORIES = new Set<string>(['STEEL_MILL_SAPCO', 'FASTENERS', 'SUBCONTRACT_SERVICE', 'GENERAL']);
const VALID_PO_STATUSES = new Set<string>(['DRAFT', 'ISSUED', 'PARTIALLY_RECEIVED', 'RECEIVED', 'CLOSED', 'CANCELLED']);

export interface ProcurementRouterContext {
  getPartsStore: () => any[];
  postInventoryDocument: (
    document: InventoryDocument,
    user: { uid: string; displayName: string },
    options?: { idempotencyKey?: string; excludeDocumentNumberFromFingerprint?: boolean },
  ) => Promise<{
    success: boolean;
    error?: string;
    errorCode?: string;
    statusCode?: number;
    dbDocumentId?: string;
    dbDocumentNumber?: string;
    postedDocument?: InventoryDocument;
    idempotentReplay?: boolean;
  }>;
  invalidateAllApiReadCache: () => void;
}

function sendProcurementError(res: Response, err: unknown, fallbackMessage: string) {
  if (err instanceof ProcurementError) {
    return res.status(err.statusCode).json({
      success: false,
      code: err.code,
      error: err.message,
    });
  }
  return res.status(500).json({
    success: false,
    code: 'PROCUREMENT_INTERNAL_ERROR',
    error: err instanceof Error ? err.message : fallbackMessage,
  });
}

function extractActorFromReq(req: Request): { uid: string; displayName: string } {
  const anyReq = req as any;
  const authUser = anyReq.user || anyReq.authUser || null;
  const body = req.body || {};
  return {
    uid: String(authUser?.uid || authUser?.id || body.actorUserId || body.createdByUserId || 'USR-PROCUREMENT'),
    displayName: String(
      authUser?.displayName || authUser?.name || body.actorName || body.createdByName || 'واحد تدارکات و خرید',
    ),
  };
}

function ensureDbConfigured(res: Response): boolean {
  if (!isDatabaseUrlConfigured()) {
    res.status(503).json({
      success: false,
      code: 'PROCUREMENT_DB_UNAVAILABLE',
      error: 'اتصال پایگاه داده PostgreSQL پیکربندی نشده است؛ ماژول تدارکات نیازمند اتصال فعال دیتابیس است.',
    });
    return false;
  }
  return true;
}

export function createProcurementRouter(ctx: ProcurementRouterContext): express.Router {
  const router = express.Router();

  const invalidateCaches = () => {
    clearAdvancedPlanningControlCache();
    ctx.invalidateAllApiReadCache();
  };

  // =========================================================================
  // 0. OVERVIEW & REFERENCE MASTER DATA (Parts, Warehouses, Contracts, Units)
  // =========================================================================

  router.get('/overview', async (_req: Request, res: Response) => {
    if (!ensureDbConfigured(res)) return;
    try {
      const data = await getProcurementOverview();
      return res.json({ success: true, data });
    } catch (err) {
      return sendProcurementError(res, err, 'خطا در بارگذاری داشبورد تدارکات و خرید');
    }
  });

  router.get('/reference-data', async (_req: Request, res: Response) => {
    try {
      if (isDatabaseUrlConfigured()) {
        const prisma = getPrismaClient();
        const [parts, warehouses, contracts, units] = await Promise.all([
          prisma.part.findMany({
            where: { active: true },
            select: {
              id: true,
              partNumber: true,
              name: true,
              category: true,
              leadTimeDays: true,
              unitId: true,
              unit: { select: { id: true, code: true, name: true } },
            },
            orderBy: { partNumber: 'asc' },
            take: 1500,
          }),
          prisma.warehouse.findMany({
            where: { active: true },
            select: { id: true, code: true, name: true, type: true },
            orderBy: { code: 'asc' },
            take: 100,
          }),
          prisma.materialContract.findMany({
            select: { id: true, contractNumber: true, title: true, status: true },
            orderBy: { createdAt: 'desc' },
            take: 200,
          }),
          prisma.unitOfMeasure.findMany({
            select: { id: true, code: true, name: true },
            orderBy: { code: 'asc' },
            take: 50,
          }),
        ]);
        return res.json({
          success: true,
          data: {
            parts: parts.map(p => ({
              id: p.id,
              partNumber: p.partNumber,
              name: p.name,
              category: p.category,
              leadTimeDays: p.leadTimeDays,
              unitId: p.unitId,
              unitCode: p.unit?.code || 'KG',
            })),
            warehouses,
            contracts,
            units: units.map(u => ({ id: u.id, code: u.code, nameFa: u.name })),
          },
        });
      }
      const fallbackParts = (ctx.getPartsStore() || []).map((p: any) => ({
        id: p.id,
        partNumber: p.code || p.partNumber || p.id,
        name: p.name || '',
        category: p.category || 'RAW_MATERIAL',
        leadTimeDays: Number(p.leadTimeDays || 7),
        unitId: p.unitId || '',
        unitCode: p.unit || 'KG',
      }));
      return res.json({
        success: true,
        data: { parts: fallbackParts, warehouses: [], contracts: [], units: [] },
      });
    } catch (err) {
      return sendProcurementError(res, err, 'خطا در دریافت اطلاعات پایه تدارکات');
    }
  });

  // =========================================================================
  // 1. SUPPLIERS & APPROVED VENDOR LIST (AVL)
  // =========================================================================

  router.get('/suppliers', async (req: Request, res: Response) => {
    if (!ensureDbConfigured(res)) return;
    try {
      const rawStatus = typeof req.query.status === 'string' ? req.query.status.trim().toUpperCase() : undefined;
      const rawCategory = typeof req.query.category === 'string' ? req.query.category.trim().toUpperCase() : undefined;
      const status = rawStatus && VALID_SUPPLIER_STATUSES.has(rawStatus) ? (rawStatus as SupplierStatus) : undefined;
      const category =
        rawCategory && VALID_SUPPLIER_CATEGORIES.has(rawCategory) ? (rawCategory as SupplierCategory) : undefined;
      const search = typeof req.query.search === 'string' ? req.query.search.trim() : undefined;
      const data = await listSuppliers({ status, category, search });
      return res.json({ success: true, data });
    } catch (err) {
      return sendProcurementError(res, err, 'خطا در دریافت فهرست تامین‌کنندگان');
    }
  });

  router.post('/suppliers', async (req: Request, res: Response) => {
    if (!ensureDbConfigured(res)) return;
    try {
      const actor = extractActorFromReq(req);
      const created = await createSupplier(req.body, actor.displayName);
      invalidateCaches();
      return res.status(201).json({
        success: true,
        message: `تامین‌کننده «${created.name}» با کد ${created.code} ثبت شد.`,
        data: created,
      });
    } catch (err) {
      return sendProcurementError(res, err, 'خطا در ثبت تامین‌کننده جدید');
    }
  });

  router.patch('/suppliers/:id', async (req: Request, res: Response) => {
    if (!ensureDbConfigured(res)) return;
    try {
      const actor = extractActorFromReq(req);
      const updated = await updateSupplier(String(req.params.id || ''), req.body, actor.displayName);
      invalidateCaches();
      return res.json({
        success: true,
        message: `مشخصات تامین‌کننده «${updated.name}» به‌روزرسانی شد.`,
        data: updated,
      });
    } catch (err) {
      return sendProcurementError(res, err, 'خطا در ویرایش تامین‌کننده');
    }
  });

  router.get('/catalog', async (req: Request, res: Response) => {
    if (!ensureDbConfigured(res)) return;
    try {
      const supplierId = typeof req.query.supplierId === 'string' ? req.query.supplierId.trim() : undefined;
      const partId = typeof req.query.partId === 'string' ? req.query.partId.trim() : undefined;
      const data = await listSupplierPartCatalog({ supplierId, partId });
      return res.json({ success: true, data });
    } catch (err) {
      return sendProcurementError(res, err, 'خطا در دریافت کاتالوگ تامین‌کنندگان مجاز (AVL)');
    }
  });

  router.post('/catalog', async (req: Request, res: Response) => {
    if (!ensureDbConfigured(res)) return;
    try {
      const saved = await upsertSupplierPartCatalog(req.body);
      invalidateCaches();
      return res.status(201).json({
        success: true,
        message: `قلم «${saved.partNumber}» در کاتالوگ تامین‌کننده «${saved.supplierName}» ذخیره شد.`,
        data: saved,
      });
    } catch (err) {
      return sendProcurementError(res, err, 'خطا در ذخیره کاتالوگ تامین‌کننده مجاز');
    }
  });

  router.delete('/catalog/:id', async (req: Request, res: Response) => {
    if (!ensureDbConfigured(res)) return;
    try {
      const deleted = await deleteSupplierPartCatalog(String(req.params.id || ''));
      if (!deleted) {
        return res.status(404).json({ success: false, error: 'ردیف کاتالوگ یافت نشد.' });
      }
      invalidateCaches();
      return res.json({ success: true, message: 'ردیف کاتالوگ تامین‌کننده حذف شد.' });
    } catch (err) {
      return sendProcurementError(res, err, 'خطا در حذف ردیف کاتالوگ');
    }
  });

  // =========================================================================
  // 2. REQUEST FOR QUOTATION (RFQ) & MULTI-VENDOR QUOTES
  // =========================================================================

  router.get('/rfqs', async (_req: Request, res: Response) => {
    if (!ensureDbConfigured(res)) return;
    try {
      const data = await listRfqs();
      return res.json({ success: true, data });
    } catch (err) {
      return sendProcurementError(res, err, 'خطا در دریافت لیست استعلام‌های قیمت (RFQ)');
    }
  });

  router.post('/rfqs', async (req: Request, res: Response) => {
    if (!ensureDbConfigured(res)) return;
    try {
      const actor = extractActorFromReq(req);
      const created = await createRfq({ ...(req.body || {}), createdByName: actor.displayName });
      invalidateCaches();
      return res.status(201).json({
        success: true,
        message: `استعلام قیمت «${created.rfqNumber}» ایجاد شد.`,
        data: created,
      });
    } catch (err) {
      return sendProcurementError(res, err, 'خطا در ایجاد استعلام قیمت');
    }
  });

  router.post('/rfqs/:id/quotes', async (req: Request, res: Response) => {
    if (!ensureDbConfigured(res)) return;
    try {
      const updated = await submitRfqVendorQuote(String(req.params.id || ''), req.body);
      invalidateCaches();
      return res.status(201).json({
        success: true,
        message: `پیشنهاد قیمت تامین‌کننده در استعلام «${updated.rfqNumber}» ثبت شد.`,
        data: updated,
      });
    } catch (err) {
      return sendProcurementError(res, err, 'خطا در ثبت پیشنهاد قیمت تامین‌کننده');
    }
  });

  router.post('/rfqs/:id/award', async (req: Request, res: Response) => {
    if (!ensureDbConfigured(res)) return;
    try {
      const actor = extractActorFromReq(req);
      const result = await awardRfqAndCreatePo(String(req.params.id || ''), {
        ...(req.body || {}),
        createdByName: actor.displayName,
      });
      invalidateCaches();
      return res.status(201).json({
        success: true,
        message: result.purchaseOrder
          ? `برنده استعلام «${result.rfq.rfqNumber}» انتخاب و سفارش خرید رسمی «${result.purchaseOrder.poNumber}» صادر شد.`
          : `برنده استعلام «${result.rfq.rfqNumber}» ثبت شد.`,
        data: result,
      });
    } catch (err) {
      return sendProcurementError(res, err, 'خطا در انتخاب برنده استعلام و صدور PO');
    }
  });

  // =========================================================================
  // 3. PURCHASE ORDERS (PO) & REAL WAREHOUSE GOODS RECEIPT (GRN 101)
  // =========================================================================

  router.get('/purchase-orders', async (req: Request, res: Response) => {
    if (!ensureDbConfigured(res)) return;
    try {
      const rawStatus = typeof req.query.status === 'string' ? req.query.status.trim().toUpperCase() : undefined;
      const status = rawStatus && VALID_PO_STATUSES.has(rawStatus) ? (rawStatus as PurchaseOrderStatus) : undefined;
      const supplierId = typeof req.query.supplierId === 'string' ? req.query.supplierId.trim() : undefined;
      const data = await listPurchaseOrders({ status, supplierId });
      return res.json({ success: true, data });
    } catch (err) {
      return sendProcurementError(res, err, 'خطا در دریافت لیست سفارش‌های خرید');
    }
  });

  router.get('/purchase-orders/:id', async (req: Request, res: Response) => {
    if (!ensureDbConfigured(res)) return;
    try {
      const data = await getPurchaseOrderById(String(req.params.id || ''));
      return res.json({ success: true, data });
    } catch (err) {
      return sendProcurementError(res, err, 'خطا در دریافت جزئیات سفارش خرید');
    }
  });

  router.post('/purchase-orders', async (req: Request, res: Response) => {
    if (!ensureDbConfigured(res)) return;
    try {
      const actor = extractActorFromReq(req);
      const idempotencyKey =
        typeof req.headers['idempotency-key'] === 'string'
          ? req.headers['idempotency-key'].trim()
          : req.body?.idempotencyKey;
      const poInput = {
        ...(req.body || {}),
        createdByUserId: actor.uid,
        createdByName: actor.displayName,
        idempotencyKey: idempotencyKey || undefined,
      };

      // Check configurable PO_APPROVAL workflow rule (no-op when no active rule matches)
      const rawLines: any[] = Array.isArray(poInput.lines) ? poInput.lines : [];
      const estimatedGrandTotal = rawLines.reduce((sum, l) => {
        const qty = Number(l?.orderedQty ?? 0);
        const price = Number(l?.unitPriceToman ?? 0);
        const disc = Number(l?.discountPercent ?? 0);
        const tax = Number(l?.taxPercent ?? 10);
        if (!Number.isFinite(qty) || !Number.isFinite(price) || qty <= 0 || price < 0) return sum;
        const net = qty * price * (1 - disc / 100);
        return sum + net * (1 + tax / 100);
      }, 0);

      const ruleMatch = await checkApprovalRequired({
        documentType: 'PO_APPROVAL',
        amountToman: Math.round(estimatedGrandTotal * 100) / 100,
      }).catch(() => null);

      if (ruleMatch) {
        const approvalRequest = await createApprovalRequest({
          ruleMatch,
          documentType: 'PO_APPROVAL',
          targetEntityName: 'PurchaseOrder',
          targetEntityId: String(poInput.supplierId || 'NEW-PO'),
          targetDocumentNumber: poInput.rfqId ? `RFQ:${String(poInput.rfqId)}` : null,
          summaryTitle: `درخواست تایید صدور سفارش خرید (${Math.round(estimatedGrandTotal).toLocaleString('en-US')} تومان)`,
          summaryDescription: `سفارش خرید شامل ${rawLines.length} قلم با مبلغ برآوردی ${Math.round(estimatedGrandTotal).toLocaleString('en-US')} تومان مشمول قانون «${ruleMatch.rule.name}» است.`,
          payloadJson: { poInput },
          requesterName: actor.displayName,
          requesterRef: actor.uid,
        });
        invalidateCaches();
        return res.status(202).json({
          success: true,
          pendingApproval: true,
          code: 'PENDING_APPROVAL',
          message: `سفارش خرید به دلیل عبور از آستانه قانون «${ruleMatch.rule.name}» در کارتابل تایید (${approvalRequest.requestNumber}) ثبت شد.`,
          approvalRequest,
        });
      }

      const created = await createPurchaseOrder(poInput);
      invalidateCaches();
      return res.status(201).json({
        success: true,
        message: `سفارش خرید رسمی «${created.poNumber}» با موفقیت صادر شد.`,
        data: created,
      });
    } catch (err) {
      return sendProcurementError(res, err, 'خطا در صدور سفارش خرید');
    }
  });

  router.post('/purchase-orders/:id/cancel', async (req: Request, res: Response) => {
    if (!ensureDbConfigured(res)) return;
    try {
      const reason = typeof req.body?.reason === 'string' ? req.body.reason.trim() : undefined;
      const updated = await cancelPurchaseOrder(String(req.params.id || ''), reason);
      invalidateCaches();
      return res.json({
        success: true,
        message: `سفارش خرید «${updated.poNumber}» ابطال شد.`,
        data: updated,
      });
    } catch (err) {
      return sendProcurementError(res, err, 'خطا در ابطال سفارش خرید');
    }
  });

  /**
   * Posts a real InventoryDocument (Movement 101 RECEIPT) against a PurchaseOrder inside
   * a Serializable transaction, atomically updating StockBalance, PurchaseOrderLine.receivedQty,
   * PurchaseRequisitionReceiptLink (if PO came from a PR), and Supplier OTIF.
   */
  router.post('/purchase-orders/:id/goods-receipt', async (req: Request, res: Response) => {
    if (!ensureDbConfigured(res)) return;
    try {
      const po = await getPurchaseOrderById(String(req.params.id || ''));
      if (po.status === 'CANCELLED' || po.status === 'CLOSED') {
        return res.status(409).json({
          success: false,
          code: 'PROCUREMENT_INVALID_TRANSITION',
          error: `امکان ثبت رسید انبار برای سفارش خرید در وضعیت «${po.status}» وجود ندارد.`,
        });
      }

      const body = req.body || {};
      const rawLines = Array.isArray(body.lines) ? body.lines : [];
      if (rawLines.length === 0) {
        return res.status(422).json({
          success: false,
          code: 'PROCUREMENT_VALIDATION_ERROR',
          error: 'حداقل یک ردیف قلم برای ثبت رسید انبار سفارش خرید الزامی است.',
        });
      }

      const prisma = getPrismaClient();
      const requestedWh = String(body.warehouseId || '').trim();
      const dbWarehouse = requestedWh
        ? await prisma.warehouse.findFirst({
            where: { OR: [{ id: requestedWh }, { code: requestedWh }] },
          })
        : await prisma.warehouse.findFirst({ where: { active: true }, orderBy: { code: 'asc' } });

      if (!dbWarehouse) {
        return res.status(404).json({
          success: false,
          code: 'WAREHOUSE_NOT_FOUND',
          error: 'انبار مقصد معتبر برای ثبت رسید خرید یافت نشد.',
        });
      }

      const actor = extractActorFromReq(req);
      const nowIso = new Date().toISOString();
      const docDate =
        typeof body.documentDate === 'string' && body.documentDate.trim()
          ? body.documentDate.trim()
          : nowIso.slice(0, 10);

      const generatedDocId = `DOC-${crypto.randomUUID().slice(0, 8)}`;
      const defaultOwnership = po.materialContractId ? 'SAPCO_SUPPLIER_OWNED' : 'COMPANY_OWNED';

      const docLines: InventoryDocumentLine[] = [];
      let totalQty = 0;
      let totalWeightKg = 0;

      for (let i = 0; i < rawLines.length; i++) {
        const item = rawLines[i];
        const poLine = po.lines.find(l => l.id === item.purchaseOrderLineId);
        if (!poLine) {
          return res.status(404).json({
            success: false,
            code: 'PROCUREMENT_NOT_FOUND',
            error: `ردیف سفارش خرید شماره ${i + 1} در PO «${po.poNumber}» یافت نشد.`,
          });
        }
        const qty = Number(item.quantity);
        if (!Number.isFinite(qty) || qty <= 0) {
          return res.status(422).json({
            success: false,
            code: 'PROCUREMENT_VALIDATION_ERROR',
            error: `مقدار رسید ردیف ${poLine.lineNumber} باید بزرگ‌تر از صفر باشد.`,
          });
        }

        const unitCode = String(item.unit || poLine.unitCode || 'KG').toUpperCase() as UnitOfMeasure;
        const qtyKg =
          item.quantityKg !== undefined && item.quantityKg !== null && Number(item.quantityKg) > 0
            ? Number(item.quantityKg)
            : unitCode === 'KG'
              ? qty
              : 0;

        totalQty += qty;
        totalWeightKg += qtyKg;

        docLines.push({
          id: `LN-${crypto.randomUUID().slice(0, 8)}`,
          documentId: generatedDocId,
          lineNumber: i + 1,
          partId: poLine.partId,
          partCode: poLine.partNumber,
          partName: poLine.partName,
          ownership: poLine.materialContractId ? 'SAPCO_SUPPLIER_OWNED' : defaultOwnership,
          quantity: qty,
          unit: unitCode,
          quantityKg: qtyKg,
          qualityStatus:
            item.qualityStatus === 'QUARANTINE' || item.qualityStatus === 'QUALITY_BLOCKED'
              ? item.qualityStatus
              : 'AVAILABLE',
          movementType: '101',
          unitCost: poLine.unitPriceToman,
          locationCode: typeof item.locationCode === 'string' && item.locationCode.trim() ? item.locationCode.trim() : undefined,
          lotNumber: typeof item.lotNumber === 'string' && item.lotNumber.trim() ? item.lotNumber.trim() : undefined,
          contractId: poLine.materialContractId || po.materialContractId || undefined,
          contractNumber: poLine.contractNumber || po.contractNumber || undefined,
          purchaseOrderId: po.id,
          purchaseOrderLineId: poLine.id,
          poNumber: po.poNumber,
          allowPoOverReceipt: Boolean(item.allowPoOverReceipt ?? body.allowPoOverReceipt),
          purchaseRequisitionLineId: poLine.requisitionLineId || undefined,
          allowPrOverReceipt: Boolean(item.allowPoOverReceipt ?? body.allowPoOverReceipt),
          notes:
            typeof item.notes === 'string' && item.notes.trim()
              ? item.notes.trim()
              : `رسید خرید از ${po.poNumber} (${po.supplierName})`,
        });
      }

      const generatedDocNum = `GRN-PO-${Date.now().toString().slice(-6)}-${crypto.randomUUID().slice(0, 3).toUpperCase()}`;
      const idempotencyKey =
        typeof req.headers['idempotency-key'] === 'string'
          ? req.headers['idempotency-key'].trim()
          : typeof body.idempotencyKey === 'string'
            ? body.idempotencyKey.trim()
            : undefined;

      const receiptDoc: InventoryDocument = {
        id: generatedDocId,
        documentNumber: generatedDocNum,
        documentType: 'RECEIPT_RAW_MATERIAL',
        movementType: '101',
        movementLabel: '۱۰۱ - رسید خرید کالا به انبار (Goods Receipt for PO)',
        documentDate: docDate,
        documentStatus: 'CONFIRMED',
        postingStatus: 'POSTED',
        warehouseId: dbWarehouse.id,
        warehouseName: dbWarehouse.name,
        ownership: defaultOwnership,
        contractId: po.materialContractId || undefined,
        contractNumber: po.contractNumber || undefined,
        referenceType: 'PURCHASE_ORDER',
        referenceNumber: po.poNumber,
        purchaseOrderId: po.id,
        poNumber: po.poNumber,
        allowPoOverReceipt: Boolean(body.allowPoOverReceipt),
        idempotencyKey,
        auditNote:
          typeof body.notes === 'string' && body.notes.trim()
            ? body.notes.trim()
            : `رسید انبار ۱۰۱ مرتبط با سفارش خرید ${po.poNumber} — تامین‌کننده: ${po.supplierName}`,
        lines: docLines,
        totalQuantity: Math.round(totalQty * 1000) / 1000,
        totalWeightKg: Math.round(totalWeightKg * 1000) / 1000,
        createdByUid: actor.uid,
        createdByName: actor.displayName,
        createdAt: nowIso,
        updatedAt: nowIso,
      };

      const postRes = await ctx.postInventoryDocument(receiptDoc, actor, {
        idempotencyKey,
        excludeDocumentNumberFromFingerprint: true,
      });

      if (!postRes.success) {
        return res.status(postRes.statusCode || 409).json({
          success: false,
          code: postRes.errorCode || 'INVENTORY_POST_FAILED',
          error: postRes.error || 'ثبت رسید انبار برای سفارش خرید ناموفق بود.',
        });
      }

      invalidateCaches();
      const updatedPo = await getPurchaseOrderById(po.id);

      return res.status(postRes.idempotentReplay ? 200 : 201).json({
        success: true,
        idempotentReplay: Boolean(postRes.idempotentReplay),
        message: `رسید انبار «${postRes.dbDocumentNumber || generatedDocNum}» برای سفارش خرید «${po.poNumber}» با موفقیت ثبت و با کاردکس، PR و OTIF همگام‌سازی شد.`,
        data: {
          purchaseOrder: updatedPo,
          inventoryDocumentId: postRes.dbDocumentId,
          inventoryDocumentNumber: postRes.dbDocumentNumber || generatedDocNum,
        },
      });
    } catch (err) {
      return sendProcurementError(res, err, 'خطا در ثبت رسید انبار سفارش خرید');
    }
  });

  // =========================================================================
  // 4. VENDOR INVOICES & 3-WAY MATCH (PO <-> GRN <-> INVOICE)
  // =========================================================================

  router.get('/invoices', async (_req: Request, res: Response) => {
    if (!ensureDbConfigured(res)) return;
    try {
      const data = await listVendorInvoices();
      return res.json({ success: true, data });
    } catch (err) {
      return sendProcurementError(res, err, 'خطا در دریافت لیست صورتحساب‌های تامین‌کنندگان');
    }
  });

  router.post('/invoices', async (req: Request, res: Response) => {
    if (!ensureDbConfigured(res)) return;
    try {
      const actor = extractActorFromReq(req);
      const created = await createVendorInvoiceAndMatch({
        ...(req.body || {}),
        createdByName: actor.displayName,
      });
      invalidateCaches();
      return res.status(201).json({
        success: true,
        message:
          created.status === 'MATCHED'
            ? `صورتحساب «${created.invoiceNumber}» ثبت و تطبیق سه‌طرفه با موفقیت تأیید شد.`
            : `صورتحساب «${created.invoiceNumber}» ثبت شد ولی در تطبیق سه‌طرفه دارای مغایرت (${created.status}) است.`,
        data: created,
      });
    } catch (err) {
      return sendProcurementError(res, err, 'خطا در ثبت صورتحساب و تطبیق سه‌طرفه');
    }
  });

  router.patch('/invoices/:id/payment', async (req: Request, res: Response) => {
    if (!ensureDbConfigured(res)) return;
    try {
      const actor = extractActorFromReq(req);
      const status = String(req.body?.status || '').toUpperCase() as
        | 'APPROVED_FOR_PAYMENT'
        | 'PAID'
        | 'CANCELLED';
      if (!['APPROVED_FOR_PAYMENT', 'PAID', 'CANCELLED'].includes(status)) {
        return res.status(422).json({
          success: false,
          code: 'PROCUREMENT_VALIDATION_ERROR',
          error: 'وضعیت پرداخت درخواستی نامعتبر است (APPROVED_FOR_PAYMENT / PAID / CANCELLED).',
        });
      }
      const updated = await updateVendorInvoicePaymentStatus(String(req.params.id || ''), {
        status,
        overrideReason: typeof req.body?.overrideReason === 'string' ? req.body.overrideReason.trim() : undefined,
        actorName: actor.displayName,
      });
      invalidateCaches();
      return res.json({
        success: true,
        message: `وضعیت صورتحساب «${updated.invoiceNumber}» به «${updated.status}» تغییر یافت.`,
        data: updated,
      });
    } catch (err) {
      return sendProcurementError(res, err, 'خطا در به‌روزرسانی وضعیت پرداخت صورتحساب');
    }
  });

  // =========================================================================
  // 5. REAL SUPPLIER OTIF SCORECARDS & MRP LEAD-TIME FEEDBACK
  // =========================================================================

  router.get('/scorecards', async (_req: Request, res: Response) => {
    if (!ensureDbConfigured(res)) return;
    try {
      const data = await getRealSupplierScorecards();
      return res.json({ success: true, data });
    } catch (err) {
      return sendProcurementError(res, err, 'خطا در محاسبه کارت امتیاز OTIF تامین‌کنندگان');
    }
  });

  router.post('/scorecards/apply-leadtime', async (req: Request, res: Response) => {
    if (!ensureDbConfigured(res)) return;
    try {
      const body = req.body || {};
      const actualLeadTimeDays = Number(body.actualLeadTimeDays);
      if (!Number.isFinite(actualLeadTimeDays) || actualLeadTimeDays <= 0) {
        return res.status(422).json({
          success: false,
          code: 'PROCUREMENT_VALIDATION_ERROR',
          error: 'مدت زمان واقعی تحویل (روز) باید عدد مثبت باشد.',
        });
      }
      const result = await applySupplierLeadTimeToMrpParts({
        supplierId: typeof body.supplierId === 'string' ? body.supplierId : undefined,
        supplierCode: typeof body.supplierCode === 'string' ? body.supplierCode : undefined,
        actualLeadTimeDays,
        partIds: Array.isArray(body.partIds) ? body.partIds.map(String) : undefined,
      });
      invalidateCaches();
      return res.json({
        success: true,
        message: `زمان تأمین واقعی (${result.appliedLeadTimeDays} روز) برای ${result.updatedPartsCount} قطعه در موتور MRP اعمال شد.`,
        data: result,
      });
    } catch (err) {
      return sendProcurementError(res, err, 'خطا در اعمال Lead Time واقعی به MRP');
    }
  });

  return router;
}
