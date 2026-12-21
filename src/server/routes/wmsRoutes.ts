import express, { Request, Response } from 'express';
import {
  WmsOperationError,
  executeBinToBinTransfer,
  listWarehouseBinsWithUtilization,
  suggestPickingSources,
} from '../services/wmsOperationsService';

export interface WmsRouterContext {
  invalidateAllApiReadCache: () => void;
}

function sendWmsError(res: Response, err: unknown, fallbackMessage: string) {
  if (err instanceof WmsOperationError) {
    return res.status(err.statusCode).json({
      success: false,
      code: err.code,
      error: err.message,
    });
  }
  return res.status(500).json({
    success: false,
    code: 'WMS_INTERNAL_ERROR',
    error: err instanceof Error ? err.message : fallbackMessage,
  });
}

function extractActor(req: Request): { name: string; userId?: string } {
  const anyReq = req as any;
  const authUser = anyReq.user || anyReq.authUser || null;
  const body = req.body || {};
  const name = String(
    body.actorName || authUser?.displayName || authUser?.name || 'انباردار',
  ).trim();
  const userId = String(body.actorUserId || authUser?.id || authUser?.uid || '').trim();
  return { name: name || 'انباردار', userId: userId || undefined };
}

export function createWmsRouter(ctx: WmsRouterContext): express.Router {
  const router = express.Router();

  router.get('/bins', async (req: Request, res: Response) => {
    try {
      const warehouseId = typeof req.query.warehouseId === 'string' && req.query.warehouseId.trim()
        ? req.query.warehouseId.trim()
        : undefined;
      const data = await listWarehouseBinsWithUtilization(warehouseId);
      return res.json({ success: true, data });
    } catch (err) {
      return sendWmsError(res, err, 'خطا در دریافت لیست لوکیشن‌ها و ظرفیت انبار.');
    }
  });

  router.post('/bin-transfer', async (req: Request, res: Response) => {
    try {
      const actor = extractActor(req);
      const idempotencyHeader = req.get('Idempotency-Key') || req.get('x-idempotency-key');
      const body = req.body || {};
      const data = await executeBinToBinTransfer({
        ...body,
        quantity: Number(body.quantity),
        weightKg: body.weightKg !== undefined && body.weightKg !== '' && body.weightKg !== null
          ? Number(body.weightKg)
          : undefined,
        actorName: actor.name,
        actorUserId: actor.userId,
        idempotencyKey: body.idempotencyKey || idempotencyHeader || undefined,
      });
      ctx.invalidateAllApiReadCache();
      return res.status(data.idempotentReplay ? 200 : 201).json({ success: true, data });
    } catch (err) {
      return sendWmsError(res, err, 'خطا در ثبت جابجایی داخلی بین لوکیشن‌ها (Bin-to-Bin).');
    }
  });

  router.post('/picking-suggestions', async (req: Request, res: Response) => {
    try {
      const body = req.body || {};
      const data = await suggestPickingSources({
        partId: body.partId ? String(body.partId) : undefined,
        materialGrade: body.materialGrade ? String(body.materialGrade) : undefined,
        thicknessMm:
          body.thicknessMm !== undefined && body.thicknessMm !== '' && body.thicknessMm !== null
            ? Number(body.thicknessMm)
            : undefined,
        requiredWidthMm:
          body.requiredWidthMm !== undefined && body.requiredWidthMm !== '' && body.requiredWidthMm !== null
            ? Number(body.requiredWidthMm)
            : undefined,
        requiredWeightKg: Number(body.requiredWeightKg),
        warehouseId: body.warehouseId ? String(body.warehouseId) : undefined,
      });
      return res.json({ success: true, data });
    } catch (err) {
      return sendWmsError(res, err, 'خطا در محاسبه پیشنهاد هوشمند برداشت (Offcut / FIFO).');
    }
  });

  return router;
}
