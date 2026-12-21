import express, { Request, Response } from 'express';
import {
  CoilSlittingError,
  completeSlittingPlanAndCreateOffcut,
  convertSlittingPlanToCuttingProgram,
  listSlittingPlans,
  optimizeCoilSlitting1D,
  saveSlittingPlan,
} from '../services/coilSlittingOptimizer';

export interface SlittingRouterContext {
  invalidateAllApiReadCache: () => void;
}

function sendSlittingError(res: Response, err: unknown, fallbackMessage: string) {
  if (err instanceof CoilSlittingError) {
    return res.status(err.statusCode).json({
      success: false,
      code: err.code,
      error: err.message,
    });
  }
  return res.status(500).json({
    success: false,
    code: 'SLITTING_INTERNAL_ERROR',
    error: err instanceof Error ? err.message : fallbackMessage,
  });
}

function extractActorName(req: Request): string {
  const anyReq = req as any;
  const authUser = anyReq.user || anyReq.authUser || null;
  const body = req.body || {};
  return (
    String(
      body.actorName || body.createdBy || authUser?.displayName || authUser?.name || 'مهندس برنامه‌ریزی',
    ).trim() || 'مهندس برنامه‌ریزی'
  );
}

export function createSlittingRouter(ctx: SlittingRouterContext): express.Router {
  const router = express.Router();

  router.post('/optimize', async (req: Request, res: Response) => {
    try {
      const body = req.body || {};
      const demands = Array.isArray(body.demands)
        ? body.demands.map((d: any, idx: number) => ({
            id: String(d?.id || `demand-${idx + 1}`),
            partId: d?.partId ? String(d.partId) : null,
            partCode: String(d?.partCode || `PART-${idx + 1}`),
            partName: String(d?.partName || d?.partCode || `نوار ${idx + 1}`),
            stripWidthMm: Number(d?.stripWidthMm),
            requiredStrips:
              d?.requiredStrips !== undefined && d?.requiredStrips !== '' && d?.requiredStrips !== null
                ? Number(d.requiredStrips)
                : null,
            priority: d?.priority !== undefined ? Number(d.priority) : undefined,
            moNumber: d?.moNumber ? String(d.moNumber) : null,
          }))
        : [];
      const data = optimizeCoilSlitting1D({
        coilWidthMm: Number(body.coilWidthMm),
        edgeTrimPerSideMm:
          body.edgeTrimPerSideMm !== undefined && body.edgeTrimPerSideMm !== ''
            ? Number(body.edgeTrimPerSideMm)
            : undefined,
        bladeKerfMm:
          body.bladeKerfMm !== undefined && body.bladeKerfMm !== ''
            ? Number(body.bladeKerfMm)
            : undefined,
        minUsableOffcutWidthMm:
          body.minUsableOffcutWidthMm !== undefined && body.minUsableOffcutWidthMm !== ''
            ? Number(body.minUsableOffcutWidthMm)
            : undefined,
        maxPatterns:
          body.maxPatterns !== undefined && body.maxPatterns !== ''
            ? Number(body.maxPatterns)
            : undefined,
        demands,
      });
      return res.json({ success: true, data });
    } catch (err) {
      return sendSlittingError(res, err, 'خطا در محاسبه الگوهای بهینه برش طولی کلاف (1D Slitting).');
    }
  });

  router.get('/plans', async (_req: Request, res: Response) => {
    try {
      const data = await listSlittingPlans();
      return res.json({ success: true, data });
    } catch (err) {
      return sendSlittingError(res, err, 'خطا در دریافت لیست الگوهای ذخیره‌شده برش کلاف.');
    }
  });

  router.post('/plans', async (req: Request, res: Response) => {
    try {
      const body = req.body || {};
      const data = await saveSlittingPlan({
        coilId: body.coilId ? String(body.coilId) : null,
        coilCode: String(body.coilCode || ''),
        coilWidthMm: Number(body.coilWidthMm),
        coilThicknessMm: Number(body.coilThicknessMm),
        materialGrade: String(body.materialGrade || ''),
        bladeKerfMm: Number(body.bladeKerfMm ?? 0),
        edgeTrimMm: Number(body.edgeTrimMm ?? 0),
        pattern: body.pattern,
        createdBy: extractActorName(req),
        notes: body.notes ? String(body.notes) : undefined,
      });
      ctx.invalidateAllApiReadCache();
      return res.status(201).json({ success: true, data });
    } catch (err) {
      return sendSlittingError(res, err, 'خطا در ذخیره الگوی برشکاری کلاف.');
    }
  });

  router.post('/plans/:id/convert-to-program', async (req: Request, res: Response) => {
    try {
      const body = req.body || {};
      const data = await convertSlittingPlanToCuttingProgram(req.params.id, {
        planDateJalali: body.planDateJalali ? String(body.planDateJalali) : undefined,
        shiftName: body.shiftName ? String(body.shiftName) : undefined,
        machineName: body.machineName ? String(body.machineName) : undefined,
        operatorName: body.operatorName ? String(body.operatorName) : undefined,
        cutLengthMm:
          body.cutLengthMm !== undefined && body.cutLengthMm !== '' ? Number(body.cutLengthMm) : undefined,
        actorName: extractActorName(req),
      });
      ctx.invalidateAllApiReadCache();
      return res.status(201).json({ success: true, data });
    } catch (err) {
      return sendSlittingError(res, err, 'خطا در تبدیل الگوی نواربری به برنامه برشکاری (Cutting Program).');
    }
  });

  router.post('/plans/:id/complete', async (req: Request, res: Response) => {
    try {
      const body = req.body || {};
      const data = await completeSlittingPlanAndCreateOffcut(req.params.id, {
        actualRemnantWidthMm:
          body.actualRemnantWidthMm !== undefined && body.actualRemnantWidthMm !== ''
            ? Number(body.actualRemnantWidthMm)
            : undefined,
        remnantLengthMm:
          body.remnantLengthMm !== undefined && body.remnantLengthMm !== ''
            ? Number(body.remnantLengthMm)
            : undefined,
        actualRemnantWeightKg:
          body.actualRemnantWeightKg !== undefined && body.actualRemnantWeightKg !== ''
            ? Number(body.actualRemnantWeightKg)
            : undefined,
        rackLocation: body.rackLocation ? String(body.rackLocation) : undefined,
        minOffcutWidthMm:
          body.minOffcutWidthMm !== undefined && body.minOffcutWidthMm !== ''
            ? Number(body.minOffcutWidthMm)
            : undefined,
        actorName: extractActorName(req),
      });
      ctx.invalidateAllApiReadCache();
      return res.json({ success: true, data });
    } catch (err) {
      return sendSlittingError(res, err, 'خطا در تکمیل الگوی برش و ثبت نوار مازاد.');
    }
  });

  return router;
}
