import express, { Request, Response } from 'express';
import {
  DieToolRoomError,
  checkAndTriggerDieServiceAlerts,
  getDieToolRoomOverview,
  mountDieOnMachine,
  recordDieSharpeningService,
  submitPostServiceInspection,
  unmountDieFromMachine,
} from '../services/dieToolRoomService';

export interface DieToolRoomRouterContext {
  invalidateAllApiReadCache: () => void;
}

function sendDieError(res: Response, err: unknown, fallbackMessage: string) {
  if (err instanceof DieToolRoomError) {
    return res.status(err.statusCode).json({
      success: false,
      code: err.code,
      error: err.message,
    });
  }
  return res.status(500).json({
    success: false,
    code: 'DIE_TOOLROOM_INTERNAL_ERROR',
    error: err instanceof Error ? err.message : fallbackMessage,
  });
}

function extractActorName(req: Request, fallback = 'کاربر کارگاه قالب‌سازی'): string {
  const anyReq = req as any;
  const authUser = anyReq.user || anyReq.authUser || null;
  const body = req.body || {};
  return (
    String(
      body.installerName ||
        body.unmountedByName ||
        body.performedBy ||
        body.inspectorName ||
        body.actorName ||
        authUser?.displayName ||
        authUser?.name ||
        fallback,
    ).trim() || fallback
  );
}

export function createDieToolRoomRouter(ctx: DieToolRoomRouterContext): express.Router {
  const router = express.Router();

  router.get('/overview', async (_req: Request, res: Response) => {
    try {
      const data = await getDieToolRoomOverview();
      return res.json({ success: true, data });
    } catch (err) {
      return sendDieError(res, err, 'خطا در دریافت وضعیت کارگاه قالب‌سازی.');
    }
  });

  router.post('/mount', async (req: Request, res: Response) => {
    try {
      const body = req.body || {};
      const data = await mountDieOnMachine({
        ...body,
        installerName: body.installerName ? String(body.installerName) : extractActorName(req, 'نصاب قالب'),
      });
      ctx.invalidateAllApiReadCache();
      return res.status(201).json({ success: true, data });
    } catch (err) {
      return sendDieError(res, err, 'خطا در ثبت نصب قالب روی پرس.');
    }
  });

  router.post('/mounts/:id/unmount', async (req: Request, res: Response) => {
    try {
      const body = req.body || {};
      const data = await unmountDieFromMachine(req.params.id, {
        ...body,
        unmountedByName: body.unmountedByName
          ? String(body.unmountedByName)
          : extractActorName(req, 'اپراتور خط'),
        strokesAtUnmount: Number(body.strokesAtUnmount),
      });
      ctx.invalidateAllApiReadCache();
      return res.json({ success: true, data });
    } catch (err) {
      return sendDieError(res, err, 'خطا در ثبت بازکردن قالب از پرس.');
    }
  });

  router.post('/check-service-alerts', async (_req: Request, res: Response) => {
    try {
      const triggered = await checkAndTriggerDieServiceAlerts();
      ctx.invalidateAllApiReadCache();
      return res.json({ success: true, data: { triggeredCount: triggered.length, triggered } });
    } catch (err) {
      return sendDieError(res, err, 'خطا در پایش حد نصاب تیزکاری قالب‌ها.');
    }
  });

  router.post('/services', async (req: Request, res: Response) => {
    try {
      const body = req.body || {};
      const data = await recordDieSharpeningService({
        ...body,
        performedBy: body.performedBy ? String(body.performedBy) : extractActorName(req, 'تکنسین قالب‌ساز'),
      });
      ctx.invalidateAllApiReadCache();
      return res.status(201).json({ success: true, data });
    } catch (err) {
      return sendDieError(res, err, 'خطا در ثبت سرویس و تیزکاری قالب.');
    }
  });

  router.post('/post-service-inspection', async (req: Request, res: Response) => {
    try {
      const body = req.body || {};
      const measurements = Array.isArray(body.measurements)
        ? body.measurements.map((m: any) => ({
            dimensionLabel: String(m?.dimensionLabel || ''),
            nominalMm: Number(m?.nominalMm),
            toleranceMm: Number(m?.toleranceMm),
            measuredMm: Number(m?.measuredMm),
          }))
        : [];
      const data = await submitPostServiceInspection({
        ...body,
        inspectorName: body.inspectorName ? String(body.inspectorName) : extractActorName(req, 'بازرس کنترل کیفیت'),
        measurements,
      });
      ctx.invalidateAllApiReadCache();
      return res.json({ success: true, data });
    } catch (err) {
      return sendDieError(res, err, 'خطا در ثبت بازبینی ابعادی پس از سرویس قالب.');
    }
  });

  return router;
}
