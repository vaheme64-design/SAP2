import express, { Request, Response } from 'express';
import { getPrismaClient, isDatabaseUrlConfigured } from '../db/prisma';
import {
  listCuttingProgramsFromDb,
  upsertCuttingProgramInDb,
  deleteCuttingProgramInDb,
  listPartCuttingSpecsFromDb,
  upsertPartCuttingSpecInDb,
  deletePartCuttingSpecInDb,
} from '../services/cuttingProgramService';

export interface CuttingProgramRouterContext {
  getCuttingProgramsStore: () => any[];
  setCuttingProgramsStore: (items: any[]) => void;
  getPartCuttingSpecsStore: () => Record<string, any>;
  setPartCuttingSpecsStore: (map: Record<string, any>) => void;
  getPartsStore: () => any[];
  getPhysicalCoilsStore: () => any[];
  getManufacturingOrdersStore: () => any[];
  getCuttingSequenceMeta: () => { lastCuttingNumber: number; lastMoNumber?: string; updatedAt: string };
  generateNextCuttingNumber: () => string;
  recordCuttingSequenceNumber: (cuttingNumber: string, rows?: any[]) => void;
  normalizeCuttingProgramRows: (rawRows: any, saveDefaultSpecs: boolean) => { rows: any[]; totalWeightKg: number };
  hydratePartAliasesFromSystemSetting: () => Promise<void>;
  buildLiveMoMaterialLoadsOverview: () => Promise<any[]>;
  resolveStoredPartAlias: (partId?: string | null, partCode?: string | null, directAlias?: string | null) => string | undefined;
  invalidateAllApiReadCache: () => void;
  persistInventoryAppState: () => Promise<void>;
  handleStartProduction: (req: Request, res: Response) => Promise<any>;
  handleIssueWarehouse: (req: Request, res: Response) => Promise<any>;
}

/**
 * Modular Cutting Program & Specs Router.
 * Persists programs/rows/specs to PostgreSQL tables (`CuttingProgram`, `CuttingProgramRow`, `PartCuttingSpec`)
 * when DATABASE_URL is configured instead of writing blobs to SystemSetting.
 * Mounted at `/` so exact URLs `/cutting-programs*` and `/cutting-specs*` remain unchanged.
 */
export function createCuttingProgramRouter(ctx: CuttingProgramRouterContext): express.Router {
  const router = express.Router();

  const hydrateFromRelationalDb = async () => {
    if (!isDatabaseUrlConfigured()) return;
    try {
      const [dbPrograms, dbSpecs] = await Promise.all([
        listCuttingProgramsFromDb().catch(() => null),
        listPartCuttingSpecsFromDb().catch(() => null),
      ]);
      if (Array.isArray(dbPrograms) && dbPrograms.length > 0) {
        const merged = new Map<string, any>();
        for (const p of ctx.getCuttingProgramsStore()) {
          if (p?.id) merged.set(p.id, p);
        }
        for (const p of dbPrograms) {
          if (p?.id) merged.set(p.id, p);
        }
        ctx.setCuttingProgramsStore(Array.from(merged.values()));
      }
      if (dbSpecs && typeof dbSpecs === 'object') {
        ctx.setPartCuttingSpecsStore({ ...ctx.getPartCuttingSpecsStore(), ...dbSpecs });
      }
    } catch {
      // keep in-memory cache if DB table is unreachable
    }
  };

  // GET /api/cutting-programs
  router.get('/cutting-programs', async (_req: Request, res: Response) => {
    try {
      await Promise.all([
        hydrateFromRelationalDb(),
        ctx.hydratePartAliasesFromSystemSetting(),
      ]);

      const moMaterialLoads = await ctx.buildLiveMoMaterialLoadsOverview();
      const moStatusById = new Map<string, { moNumber: string; status: string }>();
      for (const mo of moMaterialLoads) {
        moStatusById.set(mo.moId, { moNumber: mo.moNumber, status: mo.status });
        moStatusById.set(mo.moNumber, { moNumber: mo.moNumber, status: mo.status });
      }
      for (const mo of ctx.getManufacturingOrdersStore()) {
        if (!moStatusById.has(mo.id)) {
          moStatusById.set(mo.id, { moNumber: mo.moNumber, status: mo.status });
        }
        if (!moStatusById.has(mo.moNumber)) {
          moStatusById.set(mo.moNumber, { moNumber: mo.moNumber, status: mo.status });
        }
      }

      const enriched = ctx.getCuttingProgramsStore()
        .map(doc => ({
          ...doc,
          rows: (doc.rows || []).map((row: any) => {
            const liveMo =
              (row.manufacturingOrderId && moStatusById.get(row.manufacturingOrderId)) ||
              (row.manufacturingOrderNumber && moStatusById.get(row.manufacturingOrderNumber));
            const partAlias = ctx.resolveStoredPartAlias(row.partId, row.partCode, row.partAlias);
            return {
              ...row,
              ...(partAlias ? { partAlias } : {}),
              ...(liveMo
                ? {
                    manufacturingOrderNumber: liveMo.moNumber,
                    manufacturingOrderStatus: liveMo.status,
                  }
                : {}),
            };
          }),
        }))
        .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());

      const nextCuttingNumber = ctx.generateNextCuttingNumber();
      const seqMeta = ctx.getCuttingSequenceMeta();
      return res.json({
        success: true,
        data: {
          programs: enriched,
          partSpecs: ctx.getPartCuttingSpecsStore(),
          nextCuttingNumber,
          lastCuttingNumber: String(seqMeta.lastCuttingNumber),
          sequenceMeta: seqMeta,
          moMaterialLoads,
        },
      });
    } catch (err) {
      return res.status(500).json({
        success: false,
        message: err instanceof Error ? err.message : 'خطا در دریافت لیست برنامه‌های برشکاری',
      });
    }
  });

  // POST /api/cutting-programs
  router.post('/cutting-programs', async (req: Request, res: Response) => {
    try {
      await hydrateFromRelationalDb();
      const body = req.body || {};
      const saveDefaultSpecs = Boolean(body.saveDefaultSpecs);
      const { rows, totalWeightKg } = ctx.normalizeCuttingProgramRows(body.rows, saveDefaultSpecs);

      if (rows.length === 0) {
        return res.status(400).json({
          success: false,
          message: 'حداقل یک ردیف قطعه باید در برنامه برشکاری ثبت شود.',
        });
      }

      const nowIso = new Date().toISOString();
      const cuttingNumber = String(body.cuttingNumber || '').trim() || ctx.generateNextCuttingNumber();
      let newDoc: any = {
        id: `CUT-${Date.now()}-${Math.random().toString(36).slice(2, 6).toUpperCase()}`,
        cuttingNumber,
        programDateJalali: String(body.programDateJalali || '').trim() || nowIso.slice(0, 10),
        issueDateJalali: String(body.programDateJalali || body.issueDateJalali || '').trim() || nowIso.slice(0, 10),
        programDateIso: String(body.programDateIso || nowIso.slice(0, 10)).trim(),
        dayOfWeekFa: String(body.dayOfWeekFa || '').trim(),
        operatorCode: String(body.operatorCode || '').trim(),
        operatorName: body.operatorName ? String(body.operatorName).trim() : undefined,
        formCode: String(body.formCode || 'FR-023-01-1398/03/02').trim(),
        status:
          body.status === 'DRAFT' ||
          body.status === 'IN_CUTTING' ||
          body.status === 'COMPLETED' ||
          body.status === 'CANCELLED'
            ? body.status
            : 'ISSUED',
        rows,
        totalWeightKg,
        notes: String(body.notes || '').trim(),
        createdBy: body.createdBy ? String(body.createdBy).trim() : 'کاربر سیستم',
        issuerName: body.createdBy ? String(body.createdBy).trim() : 'کاربر سیستم',
        createdAt: nowIso,
        updatedAt: nowIso,
      };

      const persistedDb = await upsertCuttingProgramInDb(newDoc).catch(() => null);
      if (persistedDb) {
        newDoc = { ...newDoc, id: persistedDb.id };
      }

      if (saveDefaultSpecs && isDatabaseUrlConfigured()) {
        const specsMap = ctx.getPartCuttingSpecsStore();
        for (const r of rows) {
          if (r.partId && specsMap[r.partId]) {
            await upsertPartCuttingSpecInDb(specsMap[r.partId]).catch(() => {});
          }
        }
      }

      const list = [newDoc, ...ctx.getCuttingProgramsStore().filter(p => p.id !== newDoc.id)];
      ctx.setCuttingProgramsStore(list);
      ctx.recordCuttingSequenceNumber(newDoc.cuttingNumber, newDoc.rows);
      ctx.invalidateAllApiReadCache();
      await ctx.persistInventoryAppState();

      const nextCuttingNumber = ctx.generateNextCuttingNumber();
      const seqMeta = ctx.getCuttingSequenceMeta();
      return res.status(201).json({
        success: true,
        message: `برنامه برشکاری شماره ${newDoc.cuttingNumber} با وزن کل ${Math.round(totalWeightKg)} کیلوگرم ثبت شد (شماره بعدی پیشنهادی: ${nextCuttingNumber}).`,
        data: newDoc,
        partSpecs: ctx.getPartCuttingSpecsStore(),
        nextCuttingNumber,
        lastCuttingNumber: String(seqMeta.lastCuttingNumber),
        sequenceMeta: seqMeta,
      });
    } catch (err) {
      return res.status(500).json({
        success: false,
        message: err instanceof Error ? err.message : 'خطا در ثبت برنامه برشکاری',
      });
    }
  });

  // PUT /api/cutting-programs/:id
  router.put('/cutting-programs/:id', async (req: Request, res: Response) => {
    try {
      await hydrateFromRelationalDb();
      const id = String(req.params.id || '').trim();
      const list = ctx.getCuttingProgramsStore();
      const idx = list.findIndex(p => p.id === id);
      if (idx < 0) {
        return res.status(404).json({
          success: false,
          message: 'برنامه برشکاری مورد نظر یافت نشد.',
        });
      }

      const existing = list[idx];
      const body = req.body || {};
      const saveDefaultSpecs = Boolean(body.saveDefaultSpecs);
      const { rows, totalWeightKg } = Array.isArray(body.rows)
        ? ctx.normalizeCuttingProgramRows(body.rows, saveDefaultSpecs)
        : { rows: existing.rows, totalWeightKg: existing.totalWeightKg };

      const updated = {
        ...existing,
        cuttingNumber:
          typeof body.cuttingNumber === 'string' && body.cuttingNumber.trim()
            ? body.cuttingNumber.trim()
            : existing.cuttingNumber,
        programDateJalali:
          typeof body.programDateJalali === 'string' && body.programDateJalali.trim()
            ? body.programDateJalali.trim()
            : existing.programDateJalali,
        issueDateJalali:
          typeof body.programDateJalali === 'string' && body.programDateJalali.trim()
            ? body.programDateJalali.trim()
            : existing.programDateJalali || existing.issueDateJalali,
        programDateIso:
          typeof body.programDateIso === 'string' && body.programDateIso.trim()
            ? body.programDateIso.trim()
            : existing.programDateIso,
        dayOfWeekFa:
          typeof body.dayOfWeekFa === 'string' ? body.dayOfWeekFa.trim() : existing.dayOfWeekFa,
        operatorCode:
          typeof body.operatorCode === 'string' ? body.operatorCode.trim() : existing.operatorCode,
        operatorName:
          typeof body.operatorName === 'string' ? body.operatorName.trim() : existing.operatorName,
        status:
          body.status === 'DRAFT' ||
          body.status === 'ISSUED' ||
          body.status === 'IN_CUTTING' ||
          body.status === 'COMPLETED' ||
          body.status === 'CANCELLED'
            ? body.status
            : existing.status,
        rows,
        totalWeightKg,
        warehouseIssuedWeightKg:
          Math.round(
            rows.reduce((sum: number, r: any) => sum + (Number(r.warehouseIssuedWeightKg) || 0), 0) * 100
          ) / 100,
        warehouseIssueDocNumbers: Array.from(
          new Set(rows.map((r: any) => r.warehouseIssueDocNumber).filter((x: unknown): x is string => Boolean(x)))
        ),
        warehouseIssuedAt: existing.warehouseIssuedAt || null,
        notes: typeof body.notes === 'string' ? body.notes.trim() : existing.notes,
        updatedAt: new Date().toISOString(),
      };

      await upsertCuttingProgramInDb(updated).catch(() => null);
      if (saveDefaultSpecs && isDatabaseUrlConfigured()) {
        const specsMap = ctx.getPartCuttingSpecsStore();
        for (const r of rows) {
          if (r.partId && specsMap[r.partId]) {
            await upsertPartCuttingSpecInDb(specsMap[r.partId]).catch(() => {});
          }
        }
      }

      const nextList = [...list];
      nextList[idx] = updated;
      ctx.setCuttingProgramsStore(nextList);
      ctx.recordCuttingSequenceNumber(updated.cuttingNumber, updated.rows);
      ctx.invalidateAllApiReadCache();
      await ctx.persistInventoryAppState();

      const nextCuttingNumber = ctx.generateNextCuttingNumber();
      const seqMeta = ctx.getCuttingSequenceMeta();
      return res.json({
        success: true,
        message: `برنامه برشکاری شماره ${updated.cuttingNumber} به‌روزرسانی شد.`,
        data: updated,
        partSpecs: ctx.getPartCuttingSpecsStore(),
        nextCuttingNumber,
        lastCuttingNumber: String(seqMeta.lastCuttingNumber),
        sequenceMeta: seqMeta,
      });
    } catch (err) {
      return res.status(500).json({
        success: false,
        message: err instanceof Error ? err.message : 'خطا در ویرایش برنامه برشکاری',
      });
    }
  });

  // DELETE /api/cutting-programs/:id
  router.delete('/cutting-programs/:id', async (req: Request, res: Response) => {
    try {
      await hydrateFromRelationalDb();
      const id = String(req.params.id || '').trim();
      const list = ctx.getCuttingProgramsStore();
      const idx = list.findIndex(p => p.id === id);
      if (idx < 0) {
        return res.status(404).json({ success: false, message: 'برنامه برشکاری یافت نشد.' });
      }
      const target = list[idx];
      await deleteCuttingProgramInDb(target.id || target.cuttingNumber).catch(() => false);
      const nextList = [...list];
      nextList.splice(idx, 1);
      ctx.setCuttingProgramsStore(nextList);
      ctx.invalidateAllApiReadCache();
      await ctx.persistInventoryAppState();
      const seqMeta = ctx.getCuttingSequenceMeta();
      return res.json({
        success: true,
        message: 'برنامه برشکاری حذف شد.',
        nextCuttingNumber: ctx.generateNextCuttingNumber(),
        lastCuttingNumber: String(seqMeta.lastCuttingNumber),
        sequenceMeta: seqMeta,
      });
    } catch (err) {
      return res.status(500).json({
        success: false,
        message: err instanceof Error ? err.message : 'خطا در حذف برنامه برشکاری',
      });
    }
  });

  // GET /api/cutting-specs
  router.get('/cutting-specs', async (_req: Request, res: Response) => {
    await hydrateFromRelationalDb();
    const map = ctx.getPartCuttingSpecsStore();
    return res.json({
      success: true,
      data: Object.values(map).sort((a: any, b: any) =>
        String(a.partCode || '').localeCompare(String(b.partCode || ''), 'fa'),
      ),
      map,
    });
  });

  // PUT /api/cutting-specs/:partId
  router.put('/cutting-specs/:partId', async (req: Request, res: Response) => {
    try {
      const partId = String(req.params.partId || '').trim();
      const cutDim = Number(req.body?.defaultCutDimensionMm);
      if (!partId || !Number.isFinite(cutDim) || cutDim <= 0) {
        return res.status(400).json({
          success: false,
          message: 'شناسه قطعه و ابعاد برش معتبر (بزرگ‌تر از صفر) الزامی است.',
        });
      }
      const matchedPart = ctx.getPartsStore().find((p: any) => p.id === partId || p.code === partId);
      const resolvedId = matchedPart?.id || partId;
      const piecesPerStripRaw =
        req.body?.piecesPerStrip != null && req.body?.piecesPerStrip !== ''
          ? Number(req.body.piecesPerStrip)
          : null;
      const sideCutRaw =
        req.body?.defaultSideCutMm != null && req.body?.defaultSideCutMm !== ''
          ? Number(req.body.defaultSideCutMm)
          : null;

      const existingMap = ctx.getPartCuttingSpecsStore();
      const spec = {
        partId: resolvedId,
        partCode: String(req.body?.partCode || matchedPart?.code || resolvedId).trim(),
        partName: String(req.body?.partName || matchedPart?.name || '').trim(),
        defaultCutDimensionMm: cutDim,
        defaultSideCutMm:
          sideCutRaw !== null && Number.isFinite(sideCutRaw) && sideCutRaw >= 0 ? sideCutRaw : null,
        piecesPerStrip:
          piecesPerStripRaw !== null && Number.isFinite(piecesPerStripRaw) && piecesPerStripRaw > 0
            ? piecesPerStripRaw
            : null,
        defaultRawMaterialCode: req.body?.defaultRawMaterialCode
          ? String(req.body.defaultRawMaterialCode).trim()
          : existingMap[resolvedId]?.defaultRawMaterialCode || null,
        notes: typeof req.body?.notes === 'string' ? req.body.notes.trim() : undefined,
        updatedAt: new Date().toISOString(),
      };

      await upsertPartCuttingSpecInDb(spec).catch(() => null);
      const nextMap = { ...existingMap, [resolvedId]: spec };
      ctx.setPartCuttingSpecsStore(nextMap);
      ctx.invalidateAllApiReadCache();
      await ctx.persistInventoryAppState();

      return res.json({
        success: true,
        message: `ابعاد برش پیش‌فرض برای قطعه «${spec.partName || spec.partCode}» ذخیره شد.`,
        data: spec,
        map: nextMap,
      });
    } catch (err) {
      return res.status(500).json({
        success: false,
        message: err instanceof Error ? err.message : 'خطا در ذخیره ابعاد برش پیش‌فرض',
      });
    }
  });

  // DELETE /api/cutting-specs/:partId
  router.delete('/cutting-specs/:partId', async (req: Request, res: Response) => {
    try {
      const partId = String(req.params.partId || '').trim();
      await deletePartCuttingSpecInDb(partId).catch(() => false);
      const nextMap = { ...ctx.getPartCuttingSpecsStore() };
      delete nextMap[partId];
      ctx.setPartCuttingSpecsStore(nextMap);
      ctx.invalidateAllApiReadCache();
      await ctx.persistInventoryAppState();
      return res.json({ success: true, message: 'ابعاد برش پیش‌فرض حذف شد.' });
    } catch (err) {
      return res.status(500).json({
        success: false,
        message: err instanceof Error ? err.message : 'خطا در حذف ابعاد برش پیش‌فرض',
      });
    }
  });

  // POST /api/cutting-programs/:id/start-production
  router.post('/cutting-programs/:id/start-production', async (req: Request, res: Response) => {
    return ctx.handleStartProduction(req, res);
  });

  // POST /api/cutting-programs/:id/issue-warehouse
  router.post('/cutting-programs/:id/issue-warehouse', async (req: Request, res: Response) => {
    return ctx.handleIssueWarehouse(req, res);
  });

  // GET /api/cutting-programs/warehouse-report
  router.get('/cutting-programs/warehouse-report', async (_req: Request, res: Response) => {
    try {
      await hydrateFromRelationalDb();
      let liveCoils: Array<{
        id: string;
        coilId: string;
        coilPackNumber: string;
        partId: string;
        partCode: string;
        partName: string;
        materialGrade: string;
        heatNumber: string;
        thicknessMm: number;
        widthMm: number;
        originalWeightKg: number;
        remainingWeightKg: number;
        warehouseId: string;
        warehouseName: string;
        warehouseLocationCode: string;
        ownership: string;
        qualityStatus: string;
        physicalStatus: string;
      }> = [];

      if (isDatabaseUrlConfigured()) {
        try {
          const prisma = getPrismaClient();
          const dbCoils = await prisma.physicalCoil.findMany({
            include: {
              part: true,
              material: true,
              warehouse: true,
              warehouseLocation: true,
            },
            orderBy: { createdAt: 'desc' },
          });
          liveCoils = dbCoils.map((c: any) => ({
            id: c.id,
            coilId: c.coilId,
            coilPackNumber: c.coilPackNumber || c.coilId,
            partId: c.partId || '',
            partCode: c.part?.partNumber || '',
            partName: c.part?.name || '',
            materialGrade: c.material?.grade || '',
            heatNumber: c.heatNumber || '',
            thicknessMm: Number(c.thicknessMm || 0),
            widthMm: Number(c.widthMm || 0),
            originalWeightKg: Number(c.originalWeightKg || 0),
            remainingWeightKg: Number(c.remainingWeightKg || 0),
            warehouseId: c.warehouseId || '',
            warehouseName: c.warehouse?.name || '',
            warehouseLocationCode: c.warehouseLocation?.code || '',
            ownership: String(c.ownership || ''),
            qualityStatus: String(c.qualityStatus || 'AVAILABLE'),
            physicalStatus: String(c.physicalStatus || 'IN_STOCK'),
          }));
        } catch {
          // fallback below
        }
      }

      const physicalCoilsStore = ctx.getPhysicalCoilsStore();
      if (liveCoils.length === 0 && physicalCoilsStore.length > 0) {
        liveCoils = physicalCoilsStore.map((c: any) => ({
          id: c.id,
          coilId: c.coilId || c.id,
          coilPackNumber: c.coilPackNumber || c.coilId || c.id,
          partId: c.partId || '',
          partCode: c.partCode || '',
          partName: c.partName || '',
          materialGrade: c.materialGrade || '',
          heatNumber: c.heatNumber || '',
          thicknessMm: Number(c.thicknessMm || 0),
          widthMm: Number(c.widthMm || 0),
          originalWeightKg: Number(c.initialWeightKg || c.originalWeightKg || 0),
          remainingWeightKg: Number(c.remainingWeightKg || 0),
          warehouseId: c.warehouseId || '',
          warehouseName: c.warehouseName || 'انبار ورق و رول',
          warehouseLocationCode: c.locationCode || c.warehouseLocationCode || '',
          ownership: String(c.ownership || ''),
          qualityStatus: String(c.qualityStatus || 'AVAILABLE'),
          physicalStatus: String(c.physicalStatus || 'IN_STOCK'),
        }));
      }

      const coilByAnyKey = new Map<string, (typeof liveCoils)[number]>();
      for (const c of liveCoils) {
        coilByAnyKey.set(c.id, c);
        if (c.coilId) coilByAnyKey.set(c.coilId, c);
        if (c.coilPackNumber) coilByAnyKey.set(c.coilPackNumber, c);
      }

      const cutIssuedByCoilId = new Map<string, number>();
      const cutPlannedByCoilId = new Map<string, number>();
      const cutProgramsByCoilId = new Map<string, Set<string>>();

      const flatRows: any[] = [];
      let totalPlannedWeightKg = 0;
      let totalIssuedWeightKg = 0;
      let totalSheets = 0;

      const sortedPrograms = [...ctx.getCuttingProgramsStore()].sort(
        (a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime(),
      );

      for (const doc of sortedPrograms) {
        for (const row of doc.rows || []) {
          const matchedCoil =
            (row.coilId && coilByAnyKey.get(row.coilId)) ||
            (row.coilCode && coilByAnyKey.get(row.coilCode)) ||
            (row.coilPackSerial && coilByAnyKey.get(row.coilPackSerial)) ||
            null;

          const rowCutKg = Number(row.cutWeightKg || 0);
          const rowIssuedKg = Number(row.warehouseIssuedWeightKg || 0);
          totalPlannedWeightKg += rowCutKg;
          totalIssuedWeightKg += rowIssuedKg;
          totalSheets += Number(row.sheetCount || 0);

          if (matchedCoil) {
            cutPlannedByCoilId.set(
              matchedCoil.id,
              (cutPlannedByCoilId.get(matchedCoil.id) || 0) + rowCutKg,
            );
            cutIssuedByCoilId.set(
              matchedCoil.id,
              (cutIssuedByCoilId.get(matchedCoil.id) || 0) + rowIssuedKg,
            );
            const set = cutProgramsByCoilId.get(matchedCoil.id) || new Set<string>();
            set.add(doc.cuttingNumber);
            cutProgramsByCoilId.set(matchedCoil.id, set);
          }

          flatRows.push({
            ...row,
            programId: doc.id,
            cuttingNumber: doc.cuttingNumber,
            programDateJalali: doc.programDateJalali,
            programDateIso: doc.programDateIso,
            dayOfWeekFa: doc.dayOfWeekFa,
            operatorCode: doc.operatorCode,
            programStatus: doc.status,
            liveCoilRemainingKg: matchedCoil ? matchedCoil.remainingWeightKg : null,
            liveCoilOriginalKg: matchedCoil ? matchedCoil.originalWeightKg : null,
            liveCoilWarehouseName: matchedCoil ? matchedCoil.warehouseName : null,
            liveCoilStatus: matchedCoil ? matchedCoil.physicalStatus : null,
          });
        }
      }

      const activeCoils = liveCoils.filter(
        c => c.remainingWeightKg > 0.01 && c.physicalStatus !== 'CONSUMED' && c.physicalStatus !== 'SCRAPPED',
      );

      const coilSummaries = liveCoils.map(c => ({
        ...c,
        cutProgramPlannedKg: Math.round((cutPlannedByCoilId.get(c.id) || 0) * 100) / 100,
        cutProgramIssuedKg: Math.round((cutIssuedByCoilId.get(c.id) || 0) * 100) / 100,
        cutProgramsCount: cutProgramsByCoilId.get(c.id)?.size || 0,
        cutProgramNumbers: Array.from(cutProgramsByCoilId.get(c.id) || []),
        consumedPercent:
          c.originalWeightKg > 0
            ? Math.min(100, Math.round(((c.originalWeightKg - c.remainingWeightKg) / c.originalWeightKg) * 1000) / 10)
            : 0,
      }));

      return res.json({
        success: true,
        data: {
          summary: {
            totalPrograms: sortedPrograms.length,
            totalRows: flatRows.length,
            totalPlannedWeightKg: Math.round(totalPlannedWeightKg * 100) / 100,
            totalIssuedWeightKg: Math.round(totalIssuedWeightKg * 100) / 100,
            pendingIssueWeightKg: Math.max(0, Math.round((totalPlannedWeightKg - totalIssuedWeightKg) * 100) / 100),
            totalSheets,
            activeCoilsCount: activeCoils.length,
            totalActiveCoilsRemainingKg:
              Math.round(activeCoils.reduce((s, c) => s + c.remainingWeightKg, 0) * 100) / 100,
            totalActiveCoilsOriginalKg:
              Math.round(activeCoils.reduce((s, c) => s + c.originalWeightKg, 0) * 100) / 100,
          },
          programs: sortedPrograms,
          rows: flatRows,
          coils: coilSummaries,
        },
      });
    } catch (err) {
      return res.status(500).json({
        success: false,
        message: err instanceof Error ? err.message : 'خطا در تهیه گزارش انبار برشکاری و رول‌ها',
      });
    }
  });

  return router;
}
