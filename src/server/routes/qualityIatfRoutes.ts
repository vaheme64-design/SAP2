import express, { Request, Response } from 'express';
import {
  GaugeCalibrationError,
  createMeasuringGauge,
  listGaugeCalibrationAlerts,
  listMeasuringGauges,
  recordGaugeCalibration,
  setGaugeOutOfService,
} from '../services/gaugeCalibrationService';
import {
  SpcEngineError,
  createSpcCharacteristic,
  getSpcCharacteristicAnalysis,
  listSpcCharacteristics,
  recordSpcMeasurementSample,
} from '../services/spcEngine';
import {
  QualityIatfError,
  createEightDReport,
  listEightDReports,
  listQualityDossiers,
  updateEightDReport,
  upsertQualityDossier,
} from '../services/qualityIatfService';

export interface QualityIatfRouterContext {
  invalidateAllApiReadCache: () => void;
}

function sendIatfError(res: Response, err: unknown, fallbackMessage: string) {
  if (
    err instanceof GaugeCalibrationError ||
    err instanceof SpcEngineError ||
    err instanceof QualityIatfError
  ) {
    return res.status(err.statusCode).json({
      success: false,
      code: err.code,
      error: err.message,
    });
  }
  return res.status(500).json({
    success: false,
    code: 'QUALITY_IATF_INTERNAL_ERROR',
    error: err instanceof Error ? err.message : fallbackMessage,
  });
}

function extractActorName(req: Request): string {
  const anyReq = req as any;
  const authUser = anyReq.user || anyReq.authUser || null;
  const body = req.body || {};
  return (
    String(
      body.actorName ||
        body.updatedBy ||
        body.createdBy ||
        body.operatorName ||
        authUser?.displayName ||
        authUser?.name ||
        'مهندس تضمین کیفیت',
    ).trim() || 'مهندس تضمین کیفیت'
  );
}

export function createQualityIatfRouter(ctx: QualityIatfRouterContext): express.Router {
  const router = express.Router();

  // ---- MSA / Measuring Gauges & Calibration ----
  router.get('/gauges', async (req: Request, res: Response) => {
    try {
      const data = await listMeasuringGauges({
        status: typeof req.query.status === 'string' ? req.query.status : undefined,
        gaugeType: typeof req.query.gaugeType === 'string' ? req.query.gaugeType : undefined,
        search: typeof req.query.search === 'string' ? req.query.search : undefined,
      });
      return res.json({ success: true, data });
    } catch (err) {
      return sendIatfError(res, err, 'خطا در دریافت لیست ابزارهای اندازه‌گیری.');
    }
  });

  router.get('/gauges/alerts', async (_req: Request, res: Response) => {
    try {
      const data = await listGaugeCalibrationAlerts();
      return res.json({ success: true, data });
    } catch (err) {
      return sendIatfError(res, err, 'خطا در دریافت هشدارهای کالیبراسیون ابزارها.');
    }
  });

  router.post('/gauges', async (req: Request, res: Response) => {
    try {
      const body = req.body || {};
      const data = await createMeasuringGauge({
        ...body,
        calibrationCycleDays:
          body.calibrationCycleDays !== undefined && body.calibrationCycleDays !== ''
            ? Number(body.calibrationCycleDays)
            : undefined,
      });
      ctx.invalidateAllApiReadCache();
      return res.status(201).json({ success: true, data });
    } catch (err) {
      return sendIatfError(res, err, 'خطا در ثبت ابزار اندازه‌گیری جدید.');
    }
  });

  router.post('/gauges/:id/calibrations', async (req: Request, res: Response) => {
    try {
      const body = req.body || {};
      const data = await recordGaugeCalibration(req.params.id, {
        ...body,
        measurementError:
          body.measurementError !== undefined && body.measurementError !== '' && body.measurementError !== null
            ? Number(body.measurementError)
            : null,
        uncertainty:
          body.uncertainty !== undefined && body.uncertainty !== '' && body.uncertainty !== null
            ? Number(body.uncertainty)
            : null,
        performedBy: body.performedBy ? String(body.performedBy) : extractActorName(req),
      });
      ctx.invalidateAllApiReadCache();
      return res.status(201).json({ success: true, data });
    } catch (err) {
      return sendIatfError(res, err, 'خطا در ثبت گواهی کالیبراسیون ابزار.');
    }
  });

  router.patch('/gauges/:id/service-status', async (req: Request, res: Response) => {
    try {
      const outOfService = Boolean(req.body?.outOfService);
      const notes = typeof req.body?.notes === 'string' ? req.body.notes : undefined;
      const data = await setGaugeOutOfService(req.params.id, outOfService, notes);
      ctx.invalidateAllApiReadCache();
      return res.json({ success: true, data });
    } catch (err) {
      return sendIatfError(res, err, 'خطا در تغییر وضعیت سرویس ابزار.');
    }
  });

  // ---- SPC Characteristics & X-bar/R Analysis ----
  router.get('/spc/characteristics', async (req: Request, res: Response) => {
    try {
      const partId = typeof req.query.partId === 'string' ? req.query.partId : undefined;
      const data = await listSpcCharacteristics(partId);
      return res.json({ success: true, data });
    } catch (err) {
      return sendIatfError(res, err, 'خطا در دریافت لیست پارامترهای SPC.');
    }
  });

  router.post('/spc/characteristics', async (req: Request, res: Response) => {
    try {
      const body = req.body || {};
      const data = await createSpcCharacteristic({
        ...body,
        nominal: Number(body.nominal),
        usl: Number(body.usl),
        lsl: Number(body.lsl),
        subgroupSize:
          body.subgroupSize !== undefined && body.subgroupSize !== '' ? Number(body.subgroupSize) : 5,
        isCritical: Boolean(body.isCritical),
      });
      ctx.invalidateAllApiReadCache();
      return res.status(201).json({ success: true, data });
    } catch (err) {
      return sendIatfError(res, err, 'خطا در ایجاد پارامتر کنترلی SPC.');
    }
  });

  router.get('/spc/characteristics/:id/analysis', async (req: Request, res: Response) => {
    try {
      const data = await getSpcCharacteristicAnalysis(req.params.id);
      return res.json({ success: true, data });
    } catch (err) {
      return sendIatfError(res, err, 'خطا در محاسبه نمودارهای کنترلی و شاخص‌های Cp/Cpk.');
    }
  });

  router.post('/spc/samples', async (req: Request, res: Response) => {
    try {
      const body = req.body || {};
      const values = Array.isArray(body.values) ? body.values.map(Number) : [];
      const data = await recordSpcMeasurementSample({
        characteristicId: String(body.characteristicId || ''),
        values,
        gaugeId: body.gaugeId ? String(body.gaugeId) : null,
        shiftCode: body.shiftCode ? String(body.shiftCode) : 'MORNING',
        moNumber: body.moNumber ? String(body.moNumber) : null,
        operatorName: body.operatorName ? String(body.operatorName) : extractActorName(req),
        measuredAt: body.measuredAt ? String(body.measuredAt) : undefined,
        notes: body.notes ? String(body.notes) : null,
      });
      ctx.invalidateAllApiReadCache();
      return res.status(201).json({ success: true, data });
    } catch (err) {
      return sendIatfError(res, err, 'خطا در ثبت نمونه‌برداری SPC.');
    }
  });

  // ---- 8D Structured Corrective Action Reports ----
  router.get('/eight-d', async (req: Request, res: Response) => {
    try {
      const status = typeof req.query.status === 'string' ? req.query.status : undefined;
      const data = await listEightDReports(status);
      return res.json({ success: true, data });
    } catch (err) {
      return sendIatfError(res, err, 'خطا در دریافت لیست گزارش‌های 8D.');
    }
  });

  router.post('/eight-d', async (req: Request, res: Response) => {
    try {
      const body = req.body || {};
      const data = await createEightDReport({
        nonconformanceId: String(body.nonconformanceId || ''),
        title: body.title ? String(body.title) : undefined,
        targetCloseDate: body.targetCloseDate ? String(body.targetCloseDate) : null,
        createdBy: extractActorName(req),
      });
      ctx.invalidateAllApiReadCache();
      return res.status(201).json({ success: true, data });
    } catch (err) {
      return sendIatfError(res, err, 'خطا در ایجاد گزارش اقدام اصلاحی 8D.');
    }
  });

  router.put('/eight-d/:id', async (req: Request, res: Response) => {
    try {
      const data = await updateEightDReport(req.params.id, {
        ...(req.body || {}),
        updatedBy: extractActorName(req),
      });
      ctx.invalidateAllApiReadCache();
      return res.json({ success: true, data });
    } catch (err) {
      return sendIatfError(res, err, 'خطا در ذخیره گزارش 8D.');
    }
  });

  // ---- PPAP & PFMEA Engineering Dossiers ----
  router.get('/dossiers', async (_req: Request, res: Response) => {
    try {
      const data = await listQualityDossiers();
      return res.json({ success: true, data });
    } catch (err) {
      return sendIatfError(res, err, 'خطا در دریافت لیست پرونده‌های PPAP/PFMEA.');
    }
  });

  router.put('/dossiers/:partId', async (req: Request, res: Response) => {
    try {
      const body = req.body || {};
      const data = await upsertQualityDossier(req.params.partId, {
        ...body,
        ppapLevel: body.ppapLevel !== undefined ? Number(body.ppapLevel) : 3,
        updatedBy: extractActorName(req),
      });
      ctx.invalidateAllApiReadCache();
      return res.json({ success: true, data });
    } catch (err) {
      return sendIatfError(res, err, 'خطا در ذخیره پرونده مهندسی کیفیت (PPAP/PFMEA).');
    }
  });

  return router;
}
