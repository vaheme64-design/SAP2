import express, { Request, Response } from 'express';
import { GaugeCalibrationError } from '../services/gaugeCalibrationService';
import {
  DOWNTIME_REASONS,
  DIE_SERVICE_LABELS,
  listFirstArticleInspections,
  createFirstArticleInspection,
  listDowntimeEvents,
  createDowntimeEvent,
  getDiePmStatuses,
  recordDiePmService,
  updateDiePmConfig,
  buildShiftScorecard,
} from '../services/shopFloorKioskService';

export interface ShopFloorRouterContext {
  getDiesStore: () => any[];
  getProductionLogsStore: () => any[];
  invalidateAllApiReadCache: () => void;
}

export function createShopFloorRouter(ctx: ShopFloorRouterContext): express.Router {
  const router = express.Router();

  // GET /api/shopfloor/first-article
  router.get('/first-article', async (req: Request, res: Response) => {
    try {
      const moId = typeof req.query.moId === 'string' ? req.query.moId.trim() : undefined;
      const operationId = typeof req.query.operationId === 'string' ? req.query.operationId.trim() : undefined;
      const data = await listFirstArticleInspections({ moId, operationId });
      return res.json({ success: true, count: data.length, data });
    } catch (err) {
      return res.status(500).json({
        success: false,
        error: err instanceof Error ? err.message : 'خطا در دریافت سوابق بازرسی قطعه اول (FAI)',
      });
    }
  });

  // POST /api/shopfloor/first-article
  router.post('/first-article', async (req: Request, res: Response) => {
    try {
      const body = req.body || {};
      const moId = String(body.moId || '').trim();
      const operationId = String(body.operationId || '').trim();
      const status = String(body.status || 'APPROVED').toUpperCase();
      if (!moId || !operationId) {
        return res.status(400).json({
          success: false,
          error: 'شناسه دستور تولید (moId) و مرحله عملیاتی (operationId) الزامی است.',
        });
      }
      if (!['APPROVED', 'CONDITIONAL', 'REJECTED'].includes(status)) {
        return res.status(400).json({ success: false, error: 'وضعیت تایید قطعه اول نامعتبر است.' });
      }
      const checklist = body.checklist && typeof body.checklist === 'object' ? body.checklist : {};
      const created = await createFirstArticleInspection({
        moId,
        moNumber: String(body.moNumber || moId).trim(),
        operationId,
        stepNumber: Number(body.stepNumber) || 10,
        stepName: String(body.stepName || 'عملیات تولید').trim(),
        partId: String(body.partId || '').trim(),
        partCode: String(body.partCode || '').trim(),
        partName: String(body.partName || '').trim(),
        machineId: body.machineId ? String(body.machineId).trim() : null,
        machineName: body.machineName ? String(body.machineName).trim() : null,
        dieId: body.dieId ? String(body.dieId).trim() : null,
        dieCode: body.dieCode ? String(body.dieCode).trim() : null,
        gaugeId: body.gaugeId ? String(body.gaugeId).trim() : null,
        gaugeCode: body.gaugeCode ? String(body.gaugeCode).trim() : null,
        shiftId: String(body.shiftId || 'SHIFT-MORNING').trim(),
        shiftName: String(body.shiftName || 'شیفت صبح').trim(),
        inspectorName: String(body.inspectorName || 'بازرس QC / سرپرست خط').trim(),
        status: status as 'APPROVED' | 'CONDITIONAL' | 'REJECTED',
        checklist: {
          dimensionsOk: Boolean(checklist.dimensionsOk),
          surfaceOk: Boolean(checklist.surfaceOk),
          punchingOk: Boolean(checklist.punchingOk),
          thicknessOk: Boolean(checklist.thicknessOk),
        },
        notes: typeof body.notes === 'string' ? body.notes.trim() : undefined,
      });
      ctx.invalidateAllApiReadCache();
      return res.status(201).json({
        success: true,
        message:
          status === 'REJECTED'
            ? 'قطعه اول مردود ثبت شد؛ ادامه تولید نیازمند اصلاح قالب/تنظیم یا تایید سرپرست است.'
            : 'بازرسی قطعه اول (FAI) با موفقیت ثبت و مجوز شروع خط صادر شد.',
        data: created,
      });
    } catch (err) {
      if (err instanceof GaugeCalibrationError) {
        return res.status(err.statusCode).json({
          success: false,
          code: err.code,
          error: err.message,
        });
      }
      return res.status(500).json({
        success: false,
        error: err instanceof Error ? err.message : 'خطا در ثبت بازرسی قطعه اول (FAI)',
      });
    }
  });

  // GET /api/shopfloor/downtime
  router.get('/downtime', async (req: Request, res: Response) => {
    try {
      const shiftId = typeof req.query.shiftId === 'string' ? req.query.shiftId.trim() : undefined;
      const machineId = typeof req.query.machineId === 'string' ? req.query.machineId.trim() : undefined;
      const dateFrom = typeof req.query.dateFrom === 'string' ? req.query.dateFrom.trim() : undefined;
      const dateTo = typeof req.query.dateTo === 'string' ? req.query.dateTo.trim() : undefined;
      const events = await listDowntimeEvents({ shiftId, machineId, dateFrom, dateTo });
      return res.json({
        success: true,
        count: events.length,
        reasons: DOWNTIME_REASONS,
        data: events,
      });
    } catch (err) {
      return res.status(500).json({
        success: false,
        error: err instanceof Error ? err.message : 'خطا در دریافت سوابق توقفات کف کارخانه',
      });
    }
  });

  // POST /api/shopfloor/downtime
  router.post('/downtime', async (req: Request, res: Response) => {
    try {
      const body = req.body || {};
      const reasonCode = String(body.reasonCode || '').trim();
      const durationMinutes = Number(body.durationMinutes);
      if (!reasonCode) {
        return res.status(400).json({ success: false, error: 'انتخاب علت توقف خط الزامی است.' });
      }
      if (!Number.isFinite(durationMinutes) || durationMinutes <= 0 || durationMinutes > 1440) {
        return res.status(400).json({ success: false, error: 'مدت زمان توقف باید بین ۱ تا ۱۴۴۰ دقیقه باشد.' });
      }
      const endedAt = body.endedAt ? String(body.endedAt) : new Date().toISOString();
      const startedAt = body.startedAt
        ? String(body.startedAt)
        : new Date(new Date(endedAt).getTime() - durationMinutes * 60_000).toISOString();

      const created = await createDowntimeEvent({
        moId: body.moId ? String(body.moId).trim() : null,
        moNumber: body.moNumber ? String(body.moNumber).trim() : null,
        operationId: body.operationId ? String(body.operationId).trim() : null,
        stepName: body.stepName ? String(body.stepName).trim() : null,
        machineId: body.machineId ? String(body.machineId).trim() : null,
        machineCode: body.machineCode ? String(body.machineCode).trim() : null,
        machineName: String(body.machineName || 'خط تولید').trim(),
        dieId: body.dieId ? String(body.dieId).trim() : null,
        dieCode: body.dieCode ? String(body.dieCode).trim() : null,
        shiftId: String(body.shiftId || 'SHIFT-MORNING').trim(),
        shiftName: String(body.shiftName || 'شیفت صبح').trim(),
        operatorName: String(body.operatorName || 'اپراتور خط').trim(),
        reasonCode,
        reasonLabelFa: typeof body.reasonLabelFa === 'string' ? body.reasonLabelFa.trim() : undefined,
        isPlanned: typeof body.isPlanned === 'boolean' ? body.isPlanned : undefined,
        durationMinutes,
        startedAt,
        endedAt,
        notes: typeof body.notes === 'string' ? body.notes.trim() : undefined,
      });
      ctx.invalidateAllApiReadCache();
      return res.status(201).json({
        success: true,
        message: `توقف خط (${created.reasonLabelFa} — ${created.durationMinutes} دقیقه) ثبت شد.`,
        data: created,
      });
    } catch (err) {
      return res.status(500).json({
        success: false,
        error: err instanceof Error ? err.message : 'خطا در ثبت توقف کف کارخانه',
      });
    }
  });

  // GET /api/shopfloor/die-pm-status
  router.get('/die-pm-status', async (_req: Request, res: Response) => {
    try {
      const result = await getDiePmStatuses(ctx.getDiesStore());
      return res.json({
        success: true,
        serviceLabels: DIE_SERVICE_LABELS,
        data: result,
      });
    } catch (err) {
      return res.status(500).json({
        success: false,
        error: err instanceof Error ? err.message : 'خطا در محاسبه وضعیت عمر ضربه و نت پیشگیرانه قالب‌ها',
      });
    }
  });

  // POST /api/shopfloor/dies/:dieId/record-pm
  router.post('/dies/:dieId/record-pm', async (req: Request, res: Response) => {
    try {
      const dieId = String(req.params.dieId || '').trim();
      if (!dieId) {
        return res.status(400).json({ success: false, error: 'شناسه قالب الزامی است.' });
      }
      const body = req.body || {};
      const serviceTypeRaw = String(body.serviceType || 'SHARPENING').toUpperCase();
      const validTypes = ['SHARPENING', 'PREVENTIVE_PM', 'REPAIR', 'CALIBRATION'];
      const serviceType = (validTypes.includes(serviceTypeRaw) ? serviceTypeRaw : 'PREVENTIVE_PM') as
        | 'SHARPENING'
        | 'PREVENTIVE_PM'
        | 'REPAIR'
        | 'CALIBRATION';

      const record = await recordDiePmService({
        dieId,
        serviceType,
        performedBy: String(body.performedBy || 'مسئول قالب‌سازی').trim(),
        notes: typeof body.notes === 'string' ? body.notes.trim() : undefined,
        pmIntervalStrokes:
          body.pmIntervalStrokes != null && body.pmIntervalStrokes !== ''
            ? Number(body.pmIntervalStrokes)
            : undefined,
        diesStoreRef: ctx.getDiesStore(),
      });
      ctx.invalidateAllApiReadCache();
      return res.status(201).json({
        success: true,
        message: 'سرویس / تیزکاری قالب ثبت شد و شمارشگر دوره PM بازنشانی گردید.',
        data: record,
      });
    } catch (err) {
      return res.status(500).json({
        success: false,
        error: err instanceof Error ? err.message : 'خطا در ثبت سرویس پیشگیرانه قالب',
      });
    }
  });

  // PATCH /api/shopfloor/dies/:dieId/pm-config
  router.patch('/dies/:dieId/pm-config', async (req: Request, res: Response) => {
    try {
      const dieId = String(req.params.dieId || '').trim();
      if (!dieId) {
        return res.status(400).json({ success: false, error: 'شناسه قالب الزامی است.' });
      }
      const body = req.body || {};
      const pmIntervalStrokes =
        body.pmIntervalStrokes != null && body.pmIntervalStrokes !== ''
          ? Number(body.pmIntervalStrokes)
          : undefined;
      const currentStrokes =
        body.currentStrokes != null && body.currentStrokes !== ''
          ? Number(body.currentStrokes)
          : undefined;

      if (pmIntervalStrokes != null && (!Number.isFinite(pmIntervalStrokes) || pmIntervalStrokes < 500)) {
        return res.status(400).json({ success: false, error: 'دوره سرویس قالب باید حداقل ۵۰۰ ضرب باشد.' });
      }
      if (currentStrokes != null && (!Number.isFinite(currentStrokes) || currentStrokes < 0)) {
        return res.status(400).json({ success: false, error: 'تعداد ضرب فعلی نمی‌تواند منفی باشد.' });
      }

      await updateDiePmConfig({
        dieId,
        pmIntervalStrokes,
        currentStrokes,
        diesStoreRef: ctx.getDiesStore(),
      });
      ctx.invalidateAllApiReadCache();
      return res.json({
        success: true,
        message: 'تنظیمات دوره سرویس و شمارشگر ضرب قالب به‌روزرسانی شد.',
      });
    } catch (err) {
      return res.status(500).json({
        success: false,
        error: err instanceof Error ? err.message : 'خطا در به‌روزرسانی تنظیمات PM قالب',
      });
    }
  });

  // GET /api/shopfloor/shift-scorecard
  router.get('/shift-scorecard', async (req: Request, res: Response) => {
    try {
      const dateFrom = typeof req.query.dateFrom === 'string' ? req.query.dateFrom.trim() : undefined;
      const dateTo = typeof req.query.dateTo === 'string' ? req.query.dateTo.trim() : undefined;
      const shiftFilter = typeof req.query.shift === 'string' ? req.query.shift.trim() : undefined;
      const data = await buildShiftScorecard({
        dateFrom,
        dateTo,
        shiftFilter,
        fallbackLogs: ctx.getProductionLogsStore(),
      });
      return res.json({ success: true, data });
    } catch (err) {
      return res.status(500).json({
        success: false,
        error: err instanceof Error ? err.message : 'خطا در محاسبه کارنامه شیفتی اپراتورها و گزارش بهره‌وری',
      });
    }
  });

  return router;
}
