import express, { Request, Response } from 'express';
import {
  listMaintenanceRequests,
  createMaintenanceRequest,
  updateMaintenanceRequest,
  cancelMaintenanceRequest,
  listPmPlans,
  createPmPlan,
  completePmPlan,
  listMaintenanceSpareParts,
  createMaintenanceSparePart,
  consumeMaintenanceSparePart,
  computeTpmMetrics,
} from '../services/maintenanceService';

export interface MaintenanceRouterContext {
  assertAuthorizedRole: (req: Request, res: Response, allowedRoles: string[], actionLabel: string) => boolean;
  invalidateAllApiReadCache: () => void;
}

export function createMaintenanceRouter(ctx: MaintenanceRouterContext): express.Router {
  const router = express.Router();

  // GET /api/maintenance/requests
  router.get('/requests', async (_req: Request, res: Response) => {
    try {
      const data = await listMaintenanceRequests();
      res.json({ success: true, data });
    } catch (error) {
      res.status(500).json({
        success: false,
        error: error instanceof Error ? error.message : 'خطا در دریافت درخواست‌های تعمیرات',
      });
    }
  });

  // POST /api/maintenance/requests
  router.post('/requests', async (req: Request, res: Response) => {
    try {
      const created = await createMaintenanceRequest(req.body || {});
      ctx.invalidateAllApiReadCache();
      res.status(201).json({
        success: true,
        message: `درخواست تعمیرات ${created.requestCode} با موفقیت ثبت و به تیم نت ارجاع گردید.`,
        data: created,
      });
    } catch (error) {
      const msg = error instanceof Error ? error.message : 'خطا در ثبت درخواست تعمیرات';
      const status = msg.includes('کافی نیست') ? 409 : 500;
      res.status(status).json({ success: false, error: msg });
    }
  });

  // PUT /api/maintenance/requests/:id
  router.put('/requests/:id', async (req: Request, res: Response) => {
    try {
      const updated = await updateMaintenanceRequest(String(req.params.id || ''), req.body || {});
      if (!updated) {
        return res.status(404).json({ success: false, error: 'درخواست تعمیرات یافت نشد.' });
      }
      ctx.invalidateAllApiReadCache();
      res.json({
        success: true,
        message: 'دستور کار تعمیرات با موفقیت بروزرسانی شد.',
        data: updated,
      });
    } catch (error) {
      const msg = error instanceof Error ? error.message : 'خطا در بروزرسانی درخواست نت';
      const status = msg.includes('کافی نیست') ? 409 : 500;
      res.status(status).json({ success: false, error: msg });
    }
  });

  // POST /api/maintenance/requests/:id/cancel
  router.post('/requests/:id/cancel', async (req: Request, res: Response) => {
    try {
      if (!ctx.assertAuthorizedRole(req, res, ['ADMIN', 'PRODUCTION_MANAGER'], 'ابطال درخواست تعمیرات')) {
        return;
      }
      const id = String(req.params.id || '');
      const reason = String(req.body?.reason || 'ابطال درخواست نت').trim();
      const actor = String(req.body?.user?.displayName || 'مدیر تعمیرات و نگهداری').trim();
      const cancelled = await cancelMaintenanceRequest(id, reason, actor);
      if (!cancelled) {
        return res.status(404).json({ success: false, error: 'درخواست تعمیرات یافت نشد.' });
      }
      ctx.invalidateAllApiReadCache();
      res.json({
        success: true,
        message: `درخواست تعمیرات ${cancelled.requestCode} ابطال و در تاریخچه ثبت گردید.`,
        data: cancelled,
      });
    } catch (error) {
      res.status(500).json({
        success: false,
        error: error instanceof Error ? error.message : 'خطا در ابطال درخواست نت',
      });
    }
  });

  // DELETE /api/maintenance/requests/:id (physical delete blocked by audit policy)
  router.delete('/requests/:id', async (_req: Request, res: Response) => {
    return res.status(405).json({
      success: false,
      error: 'حذف فیزیکی درخواست تعمیرات مجاز نیست؛ وضعیت سند را ابطال کنید.',
    });
  });

  // GET /api/maintenance/pm-plans
  router.get('/pm-plans', async (_req: Request, res: Response) => {
    try {
      const data = await listPmPlans();
      res.json({ success: true, data });
    } catch (error) {
      res.status(500).json({
        success: false,
        error: error instanceof Error ? error.message : 'خطا در دریافت برنامه‌های نت پیشگیرانه',
      });
    }
  });

  // POST /api/maintenance/pm-plans
  router.post('/pm-plans', async (req: Request, res: Response) => {
    try {
      const created = await createPmPlan(req.body || {});
      ctx.invalidateAllApiReadCache();
      res.status(201).json({
        success: true,
        message: 'برنامه نت پیشگیرانه جدید در تقویم سرویس کارخانه ثبت شد.',
        data: created,
      });
    } catch (error) {
      res.status(500).json({
        success: false,
        error: error instanceof Error ? error.message : 'خطا در تعریف برنامه نت پیشگیرانه',
      });
    }
  });

  // POST /api/maintenance/pm-plans/:id/complete
  router.post('/pm-plans/:id/complete', async (req: Request, res: Response) => {
    try {
      const { executionDate, notes, technician } = req.body || {};
      const updated = await completePmPlan(String(req.params.id || ''), {
        executionDate,
        notes,
        technician,
      });
      if (!updated) {
        return res.status(404).json({ success: false, error: 'برنامه نت پیشگیرانه یافت نشد.' });
      }
      ctx.invalidateAllApiReadCache();
      res.json({
        success: true,
        message: `سرویس دوره‌ای «${updated.title}» ثبت و موعد بعدی بازتراز گردید.`,
        data: updated,
      });
    } catch (error) {
      res.status(500).json({
        success: false,
        error: error instanceof Error ? error.message : 'خطا در ثبت انجام سرویس نت',
      });
    }
  });

  // GET /api/maintenance/spare-parts
  router.get('/spare-parts', async (_req: Request, res: Response) => {
    try {
      const data = await listMaintenanceSpareParts();
      res.json({ success: true, data });
    } catch (error) {
      res.status(500).json({
        success: false,
        error: error instanceof Error ? error.message : 'خطا در دریافت لیست قطعات یدکی',
      });
    }
  });

  // POST /api/maintenance/spare-parts
  router.post('/spare-parts', async (req: Request, res: Response) => {
    try {
      const created = await createMaintenanceSparePart(req.body || {});
      ctx.invalidateAllApiReadCache();
      res.status(201).json({
        success: true,
        message: 'قطعه یدکی جدید در انبار نت ثبت گردید.',
        data: created,
      });
    } catch (error) {
      res.status(500).json({
        success: false,
        error: error instanceof Error ? error.message : 'خطا در ثبت قطعه یدکی',
      });
    }
  });

  // POST /api/maintenance/spare-parts/:id/consume
  router.post('/spare-parts/:id/consume', async (req: Request, res: Response) => {
    try {
      const body = req.body || {};
      const quantity = Number(body.quantity);
      if (!Number.isFinite(quantity) || quantity <= 0) {
        return res.status(400).json({ success: false, error: 'مقدار مصرف قطعه یدکی باید بزرگ‌تر از صفر باشد.' });
      }
      const updated = await consumeMaintenanceSparePart(String(req.params.id || ''), {
        quantity,
        requestCode: body.requestCode ? String(body.requestCode) : undefined,
        consumedBy: body.consumedBy ? String(body.consumedBy) : undefined,
        notes: body.notes ? String(body.notes) : undefined,
      });
      ctx.invalidateAllApiReadCache();
      res.json({
        success: true,
        message: `مصرف ${quantity} ${updated.unit} از قطعه یدکی «${updated.name}» ثبت و از موجودی کسر شد.`,
        data: updated,
      });
    } catch (error) {
      const msg = error instanceof Error ? error.message : 'خطا در ثبت مصرف قطعه یدکی';
      const status = msg.includes('یافت نشد') ? 404 : msg.includes('کافی نیست') ? 409 : 400;
      res.status(status).json({ success: false, error: msg });
    }
  });

  // GET /api/maintenance/tpm-metrics
  router.get('/tpm-metrics', async (_req: Request, res: Response) => {
    try {
      const metrics = await computeTpmMetrics();
      res.json({ success: true, data: metrics });
    } catch (error) {
      res.status(500).json({
        success: false,
        error: error instanceof Error ? error.message : 'خطا در محاسبه شاخص‌های TPM',
      });
    }
  });

  return router;
}
