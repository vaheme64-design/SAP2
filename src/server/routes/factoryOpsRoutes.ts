import express, { Request, Response } from 'express';
import { isDatabaseUrlConfigured } from '../db/prisma';
import { listManufacturingOrdersDb } from '../services/productionWipService';
import type { QualityInventoryBridge } from '../qualityManagementService';
import {
  SUBCONTRACT_PROCESS_LABELS,
  NCR_DEFECT_CATEGORIES,
  listSubcontractOrders,
  createSubcontractOrder,
  recordSubcontractReturn,
  listQualityNcrs,
  createQualityNcr,
  applyNcrDisposition,
  listUsableOffcuts,
  createUsableOffcut,
  consumeOrUpdateOffcut,
  createShiftHandover,
  acknowledgeShiftHandover,
  buildExecutiveMorningBrief,
  type SubcontractProcessType,
  type NcrSeverity,
  type NcrSourceType,
  type NcrDispositionAction,
} from '../services/factoryOperationsControlService';

export interface FactoryOpsRouterContext {
  getPartsStore: () => any[];
  getDiesStore: () => any[];
  getManufacturingOrdersStore: () => any[];
  buildQualityBridge: () => Promise<QualityInventoryBridge> | QualityInventoryBridge;
  postFactoryOpsInventoryDocument: (params: any) => Promise<string>;
  invalidateAllApiReadCache: () => void;
}

export function createFactoryOpsRouter(ctx: FactoryOpsRouterContext): express.Router {
  const router = express.Router();

  // 1. Subcontracting Dispatch & Return Reconciliation
  router.get('/subcontracts', async (req: Request, res: Response) => {
    try {
      const status = typeof req.query.status === 'string' ? req.query.status.trim() : undefined;
      const vendor = typeof req.query.vendor === 'string' ? req.query.vendor.trim() : undefined;
      const data = await listSubcontractOrders({ status, vendor });
      return res.json({
        success: true,
        processLabels: SUBCONTRACT_PROCESS_LABELS,
        data,
      });
    } catch (err) {
      return res.status(500).json({
        success: false,
        error: err instanceof Error ? err.message : 'خطا در دریافت لیست حواله‌های برون‌سپاری',
      });
    }
  });

  router.post('/subcontracts', async (req: Request, res: Response) => {
    try {
      const body = req.body || {};
      const vendorName = String(body.vendorName || '').trim();
      const partId = String(body.partId || '').trim();
      const sentQty = Number(body.sentQty);
      if (!vendorName) {
        return res.status(400).json({ success: false, error: 'نام پیمانکار الزامی است.' });
      }
      if (!partId || !Number.isFinite(sentQty) || sentQty <= 0) {
        return res.status(400).json({ success: false, error: 'انتخاب قطعه و تعداد ارسال معتبر الزامی است.' });
      }
      const partsStore = ctx.getPartsStore();
      const matchedPart = partsStore.find(p => p.id === partId || p.code === partId);
      const partCode = String(body.partCode || matchedPart?.code || partId);
      const partName = String(body.partName || matchedPart?.name || partCode);
      const processType = (
        SUBCONTRACT_PROCESS_LABELS[body.processType as SubcontractProcessType]
          ? body.processType
          : 'ZINC_PLATING'
      ) as SubcontractProcessType;
      const actorName = String(body.createdBy || 'مسئول انبار و برون‌سپاری').trim();
      const warehouseId = String(body.warehouseId || 'WH-WIP').trim();
      const warehouseName = String(body.warehouseName || 'انبار نیمه‌ساخته (WIP)').trim();

      const autoPostInventory = body.autoPostInventory !== false;
      let dispatchInventoryDocNumber: string | undefined;
      if (autoPostInventory) {
        dispatchInventoryDocNumber = await ctx.postFactoryOpsInventoryDocument({
          prefix: 'SUB-OUT',
          documentType: 'TRANSFER',
          movementType: '311',
          movementLabel: '۳۱۱ - ارسال امانی به پیمانکار (Subcontracting Dispatch)',
          voucherType: 'WIP_TRANSFER_DISPATCH',
          warehouseId,
          warehouseName,
          targetWarehouseId: 'WH-SUBCONTRACT',
          targetWarehouseName: `انبار امانی پیمانکار — ${vendorName}`,
          partId: matchedPart?.id || partId,
          partCode,
          partName,
          quantity: Math.round(sentQty),
          unit: 'PCS',
          quantityKg: Number(body.sentWeightKg) || 0,
          referenceType: 'SUBCONTRACT_DISPATCH',
          referenceNumber: body.moNumber ? String(body.moNumber) : vendorName,
          actorName,
          auditAction: 'SUBCONTRACT_DISPATCH_311',
          notes: `ارسال ${Math.round(sentQty)} عدد «${partName}» به پیمانکار «${vendorName}» جهت ${SUBCONTRACT_PROCESS_LABELS[processType]}`,
        });
      }

      const created = await createSubcontractOrder({
        vendorName,
        vendorPhone: typeof body.vendorPhone === 'string' ? body.vendorPhone : undefined,
        processType,
        partId: matchedPart?.id || partId,
        partCode,
        partName,
        moId: body.moId ? String(body.moId) : null,
        moNumber: body.moNumber ? String(body.moNumber) : null,
        sentQty: Math.round(sentQty),
        sentWeightKg: body.sentWeightKg != null && body.sentWeightKg !== '' ? Number(body.sentWeightKg) : undefined,
        unitPriceRial: body.unitPriceRial != null && body.unitPriceRial !== '' ? Number(body.unitPriceRial) : undefined,
        palletCount: Number(body.palletCount) || 1,
        dispatchDate: typeof body.dispatchDate === 'string' ? body.dispatchDate : undefined,
        expectedReturnDate:
          typeof body.expectedReturnDate === 'string' && body.expectedReturnDate
            ? body.expectedReturnDate
            : new Date(Date.now() + 3 * 86_400_000).toISOString().slice(0, 10),
        driverName: typeof body.driverName === 'string' ? body.driverName : undefined,
        vehiclePlate: typeof body.vehiclePlate === 'string' ? body.vehiclePlate : undefined,
        warehouseId,
        warehouseName,
        dispatchInventoryDocNumber,
        createdBy: actorName,
        notes: typeof body.notes === 'string' ? body.notes : undefined,
      });

      ctx.invalidateAllApiReadCache();
      return res.status(201).json({
        success: true,
        message: `حواله ارسال به پیمانکار (${created.dispatchNumber}) ثبت شد${
          created.dispatchInventoryDocNumber ? ` و سند انبار ${created.dispatchInventoryDocNumber} صادر گردید` : ''
        }.`,
        data: created,
      });
    } catch (err) {
      return res.status(500).json({
        success: false,
        error: err instanceof Error ? err.message : 'خطا در ثبت حواله ارسال به پیمانکار',
      });
    }
  });

  router.post('/subcontracts/:id/return', async (req: Request, res: Response) => {
    try {
      const id = String(req.params.id || '').trim();
      const body = req.body || {};
      const existingData = await listSubcontractOrders();
      const target = existingData.orders.find(o => o.id === id || o.dispatchNumber === id);
      if (!target) {
        return res.status(404).json({ success: false, error: 'حواله برون‌سپاری یافت نشد.' });
      }

      const receivedGoodQty = Math.max(0, Math.round(Number(body.receivedGoodQty) || 0));
      const vendorScrapQty = Math.max(0, Math.round(Number(body.vendorScrapQty) || 0));
      const reworkQty = Math.max(0, Math.round(Number(body.reworkQty) || 0));
      const missingQty = Math.max(0, Math.round(Number(body.missingQty) || 0));
      const actorName = String(body.receivedBy || 'مسئول انبار / کنترل کیفیت').trim();
      const autoPostInventory = body.autoPostInventory !== false;

      let inventoryDocNumber: string | undefined;
      let scrapDocNumber: string | undefined;

      if (autoPostInventory && receivedGoodQty > 0) {
        inventoryDocNumber = await ctx.postFactoryOpsInventoryDocument({
          prefix: 'SUB-IN',
          documentType: 'TRANSFER',
          movementType: '311',
          movementLabel: '۳۱۱ - برگشت قطعه سالم از پیمانکار (Subcontract Receipt)',
          voucherType: 'RECEIPT',
          warehouseId: 'WH-SUBCONTRACT',
          warehouseName: `انبار امانی پیمانکار — ${target.vendorName}`,
          targetWarehouseId: target.warehouseId || 'WH-WIP',
          targetWarehouseName: target.warehouseName || 'انبار نیمه‌ساخته (WIP)',
          partId: target.partId,
          partCode: target.partCode,
          partName: target.partName,
          quantity: receivedGoodQty,
          unit: 'PCS',
          quantityKg: Number(body.receivedWeightKg) || 0,
          referenceType: 'SUBCONTRACT_RETURN',
          referenceNumber: target.dispatchNumber,
          actorName,
          auditAction: 'SUBCONTRACT_RETURN_GOOD',
          notes: `برگشت ${receivedGoodQty} عدد قطعه سالم از پیمانکار «${target.vendorName}» (${target.dispatchNumber})`,
        });
      }

      if (autoPostInventory && vendorScrapQty + missingQty > 0) {
        scrapDocNumber = await ctx.postFactoryOpsInventoryDocument({
          prefix: 'SUB-SCRAP',
          documentType: 'SCRAP',
          movementType: '551',
          movementLabel: '۵۵۱ - ثبت ضایعات / کسری پیمانکار در کاردکس',
          voucherType: 'SCRAP',
          warehouseId: 'WH-SUBCONTRACT',
          warehouseName: `انبار امانی پیمانکار — ${target.vendorName}`,
          partId: target.partId,
          partCode: target.partCode,
          partName: target.partName,
          quantity: vendorScrapQty + missingQty,
          unit: 'PCS',
          referenceType: 'SUBCONTRACT_DISCREPANCY',
          referenceNumber: target.dispatchNumber,
          actorName,
          auditAction: 'SUBCONTRACT_RETURN_SCRAP',
          notes: `ضایعات/کسری برگشتی از پیمانکار «${target.vendorName}» (${target.dispatchNumber}): ${vendorScrapQty} ضایعات، ${missingQty} کسری`,
        });
      }

      const updated = await recordSubcontractReturn(id, {
        receivedGoodQty,
        vendorScrapQty,
        reworkQty,
        missingQty,
        receivedWeightKg: body.receivedWeightKg != null && body.receivedWeightKg !== '' ? Number(body.receivedWeightKg) : undefined,
        driverOrWaybill: typeof body.driverOrWaybill === 'string' ? body.driverOrWaybill : undefined,
        inventoryDocNumber,
        scrapDocNumber,
        receivedBy: actorName,
        notes: typeof body.notes === 'string' ? body.notes : undefined,
      });

      ctx.invalidateAllApiReadCache();
      return res.status(201).json({
        success: true,
        message: `برگشت از پیمانکار (${target.dispatchNumber}) ثبت و با کاردکس انبار همگام‌سازی شد.`,
        data: updated,
      });
    } catch (err) {
      return res.status(400).json({
        success: false,
        error: err instanceof Error ? err.message : 'خطا در ثبت برگشت از پیمانکار',
      });
    }
  });

  // 2. Quality NCR, Quarantine & Disposition (Single Source of Truth: QualityNonconformance)
  router.get('/ncrs', async (req: Request, res: Response) => {
    try {
      const status = typeof req.query.status === 'string' ? req.query.status.trim() : undefined;
      const severity = typeof req.query.severity === 'string' ? req.query.severity.trim() : undefined;
      const data = await listQualityNcrs({ status, severity });
      return res.json({
        success: true,
        defectCategories: NCR_DEFECT_CATEGORIES,
        data,
      });
    } catch (err) {
      return res.status(500).json({
        success: false,
        error: err instanceof Error ? err.message : 'خطا در دریافت لیست گزارش‌های عدم انطباق (NCR)',
      });
    }
  });

  router.post('/ncrs', async (req: Request, res: Response) => {
    try {
      const body = req.body || {};
      const partId = String(body.partId || '').trim();
      const quarantinedQty = Number(body.quarantinedQty);
      if (!partId || !Number.isFinite(quarantinedQty) || quarantinedQty <= 0) {
        return res.status(400).json({ success: false, error: 'انتخاب قطعه و تعداد قرنطینه معتبر الزامی است.' });
      }
      const partsStore = ctx.getPartsStore();
      const matchedPart = partsStore.find(p => p.id === partId || p.code === partId);
      const partCode = String(body.partCode || matchedPart?.code || partId);
      const partName = String(body.partName || matchedPart?.name || partCode);
      const actorName = String(body.reportedBy || 'بازرس کنترل کیفیت (QC)').trim();
      const quarantineLocation = String(body.quarantineLocation || 'انبار قرنطینه کیفی (QC-HOLD)').trim();

      let quarantineInventoryDocNumber: string | undefined;
      if (body.autoPostInventory !== false) {
        quarantineInventoryDocNumber = await ctx.postFactoryOpsInventoryDocument({
          prefix: 'NCR-HLD',
          documentType: 'STOCK_STATUS_TRANSFER',
          movementType: '322',
          movementLabel: '۳۲۲ - انتقال به قرنطینه کیفی (NCR Hold)',
          voucherType: 'WIP_TRANSFER_DISPATCH',
          warehouseId: 'WH-WIP',
          warehouseName: 'انبار نیمه‌ساخته / خط تولید',
          targetWarehouseId: 'WH-QC-HOLD',
          targetWarehouseName: quarantineLocation,
          qmStatusTarget: 'QUALITY_INSPECTION',
          partId: matchedPart?.id || partId,
          partCode,
          partName,
          quantity: Math.round(quarantinedQty),
          unit: 'PCS',
          referenceType: 'QUALITY_NCR',
          referenceNumber: body.moNumber ? String(body.moNumber) : partCode,
          actorName,
          auditAction: 'NCR_QUARANTINE_HOLD',
          notes: `قرنطینه کیفی ${Math.round(quarantinedQty)} عدد «${partName}» به علت ${String(body.defectCode || 'عدم انطباق')}`,
        });
      }

      const created = await createQualityNcr(
        {
          sourceType: (['PRODUCTION_LINE', 'SUBCONTRACTOR', 'INCOMING_COIL', 'FINAL_QC'].includes(body.sourceType)
            ? body.sourceType
            : 'PRODUCTION_LINE') as NcrSourceType,
          severity: (['CRITICAL', 'MAJOR', 'MINOR'].includes(body.severity) ? body.severity : 'MAJOR') as NcrSeverity,
          defectCode: String(body.defectCode || 'DIMENSION_OUT'),
          partId: matchedPart?.id || partId,
          partCode,
          partName,
          moId: body.moId ? String(body.moId) : null,
          moNumber: body.moNumber ? String(body.moNumber) : null,
          subcontractId: body.subcontractId ? String(body.subcontractId) : null,
          subcontractNumber: body.subcontractNumber ? String(body.subcontractNumber) : null,
          coilPackSerial: body.coilPackSerial ? String(body.coilPackSerial) : null,
          quarantinedQty: Math.round(quarantinedQty),
          quarantineLocation,
          quarantineInventoryDocNumber,
          reportedBy: actorName,
          rootCause: typeof body.rootCause === 'string' ? body.rootCause : undefined,
          notes: typeof body.notes === 'string' ? body.notes : undefined,
        },
        await ctx.buildQualityBridge(),
      );

      ctx.invalidateAllApiReadCache();
      return res.status(201).json({
        success: true,
        message: `گزارش عدم انطباق ${created.ncrNumber} ثبت و در سامانه مرکزی کیفیت ذخیره شد.`,
        data: created,
      });
    } catch (err) {
      return res.status(500).json({
        success: false,
        error: err instanceof Error ? err.message : 'خطا در ثبت گزارش عدم انطباق (NCR)',
      });
    }
  });

  router.post('/ncrs/:id/disposition', async (req: Request, res: Response) => {
    try {
      const id = String(req.params.id || '').trim();
      const body = req.body || {};
      const action = String(body.action || '').toUpperCase() as Exclude<NcrDispositionAction, 'PENDING'>;
      if (!['REWORK', 'RELEASE_TO_STOCK', 'SCRAP', 'RETURN_TO_VENDOR'].includes(action)) {
        return res.status(400).json({ success: false, error: 'نوع تصمیم تعیین‌تکلیف نامعتبر است.' });
      }
      const ncrList = await listQualityNcrs();
      const target = ncrList.ncrs.find(n => n.id === id || n.ncrNumber === id);
      if (!target) {
        return res.status(404).json({ success: false, error: 'گزارش عدم انطباق یافت نشد.' });
      }
      const qty = Math.max(1, Math.round(Number(body.quantity) || 0));
      const actorName = String(body.decidedBy || 'کمیته کیفیت (QC / MRB)').trim();

      let inventoryDocNumber: string | undefined;
      if (body.autoPostInventory !== false) {
        if (action === 'RELEASE_TO_STOCK') {
          inventoryDocNumber = await ctx.postFactoryOpsInventoryDocument({
            prefix: 'NCR-REL',
            documentType: 'STOCK_STATUS_TRANSFER',
            movementType: '321',
            movementLabel: '۳۲۱ - آزادسازی از قرنطینه به موجودی سالم (UD Release)',
            voucherType: 'WIP_TRANSFER_RECEIPT',
            warehouseId: 'WH-QC-HOLD',
            warehouseName: target.quarantineLocation,
            targetWarehouseId: 'WH-FG',
            targetWarehouseName: 'انبار محصول / موجودی سالم',
            qmStatusTarget: 'UNRESTRICTED',
            partId: target.partId,
            partCode: target.partCode,
            partName: target.partName,
            quantity: qty,
            unit: 'PCS',
            referenceType: 'NCR_DISPOSITION',
            referenceNumber: target.ncrNumber,
            actorName,
            auditAction: 'NCR_RELEASE_321',
            notes: `آزادسازی ${qty} عدد «${target.partName}» از قرنطینه (${target.ncrNumber}) به موجودی سالم`,
          });
        } else if (action === 'SCRAP') {
          inventoryDocNumber = await ctx.postFactoryOpsInventoryDocument({
            prefix: 'NCR-SCR',
            documentType: 'SCRAP',
            movementType: '551',
            movementLabel: '۵۵۱ - اسقاط قطعی قطعات قرنطینه (NCR Scrap)',
            voucherType: 'SCRAP',
            warehouseId: 'WH-QC-HOLD',
            warehouseName: target.quarantineLocation,
            partId: target.partId,
            partCode: target.partCode,
            partName: target.partName,
            quantity: qty,
            unit: 'PCS',
            referenceType: 'NCR_DISPOSITION',
            referenceNumber: target.ncrNumber,
            actorName,
            auditAction: 'NCR_SCRAP_551',
            notes: `اسقاط قطعی ${qty} عدد «${target.partName}» از قرنطینه (${target.ncrNumber})`,
          });
        } else if (action === 'RETURN_TO_VENDOR') {
          inventoryDocNumber = await ctx.postFactoryOpsInventoryDocument({
            prefix: 'NCR-RTV',
            documentType: 'RETURN',
            movementType: '122',
            movementLabel: '۱۲۲ - مرجوعی کیفی به پیمانکار / تامین‌کننده',
            voucherType: 'ADJUSTMENT',
            warehouseId: 'WH-QC-HOLD',
            warehouseName: target.quarantineLocation,
            partId: target.partId,
            partCode: target.partCode,
            partName: target.partName,
            quantity: qty,
            unit: 'PCS',
            referenceType: 'NCR_DISPOSITION',
            referenceNumber: target.ncrNumber,
            actorName,
            auditAction: 'NCR_RETURN_VENDOR',
            notes: `مرجوع ${qty} عدد «${target.partName}» به پیمانکار/تامین‌کننده (${target.ncrNumber})`,
          });
        }
      }

      const updated = await applyNcrDisposition(
        id,
        {
          action,
          quantity: qty,
          decidedBy: actorName,
          rootCause: typeof body.rootCause === 'string' ? body.rootCause : undefined,
          correctiveAction: typeof body.correctiveAction === 'string' ? body.correctiveAction : undefined,
          inventoryDocNumber,
          notes: typeof body.notes === 'string' ? body.notes : undefined,
        },
        await ctx.buildQualityBridge(),
      );

      ctx.invalidateAllApiReadCache();
      return res.status(201).json({
        success: true,
        message: `تعیین‌تکلیف ${target.ncrNumber} ثبت شد${
          inventoryDocNumber ? ` و سند انبار ${inventoryDocNumber} در کاردکس اعمال گردید` : ''
        }.`,
        data: updated,
      });
    } catch (err) {
      return res.status(400).json({
        success: false,
        error: err instanceof Error ? err.message : 'خطا در ثبت تصمیم تعیین‌تکلیف NCR',
      });
    }
  });

  // 3. Usable Coil Offcuts & Strip Remnants
  router.get('/offcuts', async (req: Request, res: Response) => {
    try {
      const status = typeof req.query.status === 'string' ? req.query.status.trim() : undefined;
      const grade = typeof req.query.grade === 'string' ? req.query.grade.trim() : undefined;
      const data = await listUsableOffcuts(ctx.getPartsStore(), { status, grade });
      return res.json({ success: true, data });
    } catch (err) {
      return res.status(500).json({
        success: false,
        error: err instanceof Error ? err.message : 'خطا در دریافت لیست نوارهای مازاد و سرکلاف‌های قابل مصرف',
      });
    }
  });

  router.post('/offcuts', async (req: Request, res: Response) => {
    try {
      const body = req.body || {};
      const thicknessMm = Number(body.thicknessMm);
      const widthMm = Number(body.widthMm);
      const lengthMm = Number(body.lengthMm);
      const weightKg = Number(body.weightKg);
      if (!Number.isFinite(thicknessMm) || thicknessMm <= 0 || !Number.isFinite(weightKg) || weightKg <= 0) {
        return res.status(400).json({ success: false, error: 'ضخامت و وزن معتبر (کیلوگرم) الزامی است.' });
      }
      const materialGrade = String(body.materialGrade || 'DC01A').trim();
      const actorName = String(body.createdBy || 'اپراتور برشکاری / انبار').trim();

      let inventoryDocNumber: string | undefined;
      if (body.autoPostInventory !== false) {
        inventoryDocNumber = await ctx.postFactoryOpsInventoryDocument({
          prefix: 'REM-IN',
          documentType: 'RECEIPT_RAW_MATERIAL',
          movementType: '101',
          movementLabel: '۱۰۱ - رسید نوار مازاد / تکه‌ورق قابل مصرف به قفسه برش',
          voucherType: 'RECEIPT',
          warehouseId: 'WH-OFFCUT',
          warehouseName: String(body.storageLocation || 'قفسه نوارهای مازاد سالن برش'),
          partId: String(body.rawMaterialCode || `OFFCUT-${materialGrade}-${thicknessMm}`),
          partCode: String(body.rawMaterialCode || `REM-${materialGrade}-${thicknessMm}MM`),
          partName: `نوار مازاد ${materialGrade} ضخامت ${thicknessMm}mm عرض ${widthMm || 0}mm`,
          quantity: weightKg,
          unit: 'KG',
          quantityKg: weightKg,
          referenceType: 'USABLE_OFFCUT',
          referenceNumber: String(body.sourceCoilSerial || body.sourceCuttingNumber || 'OFFCUT'),
          actorName,
          auditAction: 'OFFCUT_RECEIPT_101',
          notes: `ثبت ${weightKg} کیلوگرم نوار/تکه‌ورق قابل مصرف (${materialGrade}، ${thicknessMm}×${widthMm}×${lengthMm}mm)`,
        });
      }

      const created = await createUsableOffcut({
        sourceCoilSerial: body.sourceCoilSerial ? String(body.sourceCoilSerial) : null,
        sourceCuttingNumber: body.sourceCuttingNumber ? String(body.sourceCuttingNumber) : null,
        rawMaterialCode: body.rawMaterialCode ? String(body.rawMaterialCode) : null,
        materialGrade,
        thicknessMm,
        widthMm: Number.isFinite(widthMm) && widthMm > 0 ? widthMm : 100,
        lengthMm: Number.isFinite(lengthMm) && lengthMm > 0 ? lengthMm : 1000,
        pieceCount: Number(body.pieceCount) || 1,
        weightKg,
        storageLocation: typeof body.storageLocation === 'string' ? body.storageLocation : undefined,
        inventoryDocNumber,
        createdBy: actorName,
        notes: typeof body.notes === 'string' ? body.notes : undefined,
      });

      ctx.invalidateAllApiReadCache();
      return res.status(201).json({
        success: true,
        message: `تکه‌ورق / نوار مازاد (${created.offcutCode}) ثبت و در موجودی قفسه برش اعمال شد.`,
        data: created,
      });
    } catch (err) {
      return res.status(500).json({
        success: false,
        error: err instanceof Error ? err.message : 'خطا در ثبت نوار مازاد / سرکلاف',
      });
    }
  });

  router.post('/offcuts/:id/action', async (req: Request, res: Response) => {
    try {
      const id = String(req.params.id || '').trim();
      const body = req.body || {};
      const action = String(body.action || '').toUpperCase() as 'RESERVE' | 'CONSUME' | 'SCRAP' | 'RELEASE';
      if (!['RESERVE', 'CONSUME', 'SCRAP', 'RELEASE'].includes(action)) {
        return res.status(400).json({ success: false, error: 'عملیات درخواستی روی نوار مازاد نامعتبر است.' });
      }
      const existingData = await listUsableOffcuts(ctx.getPartsStore());
      const existing = existingData.offcuts.find(o => o.id === id || o.offcutCode === id);
      if (!existing) {
        return res.status(404).json({ success: false, error: 'نوار مازاد یافت نشد.' });
      }
      const actorName = String(body.actorName || 'مسئول برشکاری / تولید').trim();
      let inventoryDocNumber: string | undefined;

      if (action === 'CONSUME') {
        const consumeKg =
          body.consumeWeightKg != null && Number(body.consumeWeightKg) > 0
            ? Math.min(existing.remainingWeightKg, Number(body.consumeWeightKg))
            : existing.remainingWeightKg;
        inventoryDocNumber = await ctx.postFactoryOpsInventoryDocument({
          prefix: 'REM-ISS',
          documentType: 'ISSUE_RAW_MATERIAL',
          movementType: '261',
          movementLabel: '۲۶۱ - مصرف نوار مازاد در دستور ساخت',
          voucherType: 'ISSUE',
          warehouseId: 'WH-OFFCUT',
          warehouseName: existing.storageLocation,
          partId: existing.rawMaterialCode || existing.offcutCode,
          partCode: existing.rawMaterialCode || existing.offcutCode,
          partName: `نوار مازاد ${existing.materialGrade} (${existing.thicknessMm}mm)`,
          quantity: consumeKg,
          unit: 'KG',
          quantityKg: consumeKg,
          referenceType: 'OFFCUT_CONSUME',
          referenceNumber: String(body.moNumber || existing.offcutCode),
          actorName,
          auditAction: 'OFFCUT_CONSUME_261',
          notes: `مصرف ${consumeKg} کیلوگرم از ${existing.offcutCode} برای ${body.moNumber || body.partName || 'تولید'}`,
        });
      } else if (action === 'SCRAP') {
        inventoryDocNumber = await ctx.postFactoryOpsInventoryDocument({
          prefix: 'REM-SCR',
          documentType: 'SCRAP',
          movementType: '551',
          movementLabel: '۵۵۱ - اسقاط نوار مازاد غیرقابل مصرف',
          voucherType: 'SCRAP',
          warehouseId: 'WH-OFFCUT',
          warehouseName: existing.storageLocation,
          partId: existing.rawMaterialCode || existing.offcutCode,
          partCode: existing.rawMaterialCode || existing.offcutCode,
          partName: `نوار مازاد ${existing.materialGrade} (${existing.thicknessMm}mm)`,
          quantity: existing.remainingWeightKg,
          unit: 'KG',
          quantityKg: existing.remainingWeightKg,
          referenceType: 'OFFCUT_SCRAP',
          referenceNumber: existing.offcutCode,
          actorName,
          auditAction: 'OFFCUT_SCRAP_551',
          notes: `اسقاط ${existing.remainingWeightKg} کیلوگرم از ${existing.offcutCode}`,
        });
      }

      const updated = await consumeOrUpdateOffcut(id, {
        action,
        moNumber: typeof body.moNumber === 'string' ? body.moNumber : undefined,
        partName: typeof body.partName === 'string' ? body.partName : undefined,
        consumeWeightKg: body.consumeWeightKg != null ? Number(body.consumeWeightKg) : undefined,
        inventoryDocNumber,
        notes: typeof body.notes === 'string' ? body.notes : undefined,
      });

      ctx.invalidateAllApiReadCache();
      return res.json({
        success: true,
        message: `وضعیت ${existing.offcutCode} به‌روزرسانی شد${
          inventoryDocNumber ? ` (سند کاردکس: ${inventoryDocNumber})` : ''
        }.`,
        data: updated,
      });
    } catch (err) {
      return res.status(400).json({
        success: false,
        error: err instanceof Error ? err.message : 'خطا در به‌روزرسانی نوار مازاد',
      });
    }
  });

  // 4. Executive Morning Brief & Shift Handover Logbook
  router.get('/morning-brief', async (_req: Request, res: Response) => {
    try {
      let mos: any[] = ctx.getManufacturingOrdersStore();
      if (isDatabaseUrlConfigured()) {
        const dbMos = await listManufacturingOrdersDb().catch(() => null);
        if (Array.isArray(dbMos)) mos = dbMos;
      }
      const data = await buildExecutiveMorningBrief({
        diesStoreRef: ctx.getDiesStore(),
        partsStoreRef: ctx.getPartsStore(),
        manufacturingOrdersRef: mos,
      });
      return res.json({ success: true, data });
    } catch (err) {
      return res.status(500).json({
        success: false,
        error: err instanceof Error ? err.message : 'خطا در محاسبه پنل جلسه صبحگاهی کارخانه',
      });
    }
  });

  router.post('/handovers', async (req: Request, res: Response) => {
    try {
      const body = req.body || {};
      const generalNotes = String(body.generalNotes || '').trim();
      if (!generalNotes) {
        return res.status(400).json({ success: false, error: 'ثبت خلاصه گزارش تحویل شیفت الزامی است.' });
      }
      const created = await createShiftHandover({
        handoverDate: typeof body.handoverDate === 'string' ? body.handoverDate : undefined,
        fromShift: String(body.fromShift || 'شیفت شب'),
        toShift: String(body.toShift || 'شیفت صبح'),
        outgoingSupervisor: String(body.outgoingSupervisor || 'سرپرست شیفت خروجی'),
        priorityLevel: (['NORMAL', 'HIGH', 'CRITICAL'].includes(body.priorityLevel)
          ? body.priorityLevel
          : 'NORMAL') as 'NORMAL' | 'HIGH' | 'CRITICAL',
        urgentMos: typeof body.urgentMos === 'string' ? body.urgentMos : undefined,
        machineAndDieNotes: typeof body.machineAndDieNotes === 'string' ? body.machineAndDieNotes : undefined,
        qualityAndSubcontractNotes:
          typeof body.qualityAndSubcontractNotes === 'string' ? body.qualityAndSubcontractNotes : undefined,
        generalNotes,
      });
      ctx.invalidateAllApiReadCache();
      return res.status(201).json({
        success: true,
        message: 'گزارش دفترچه تحویل شیفت با موفقیت ثبت شد.',
        data: created,
      });
    } catch (err) {
      return res.status(500).json({
        success: false,
        error: err instanceof Error ? err.message : 'خطا در ثبت دفترچه تحویل شیفت',
      });
    }
  });

  router.post('/handovers/:id/acknowledge', async (req: Request, res: Response) => {
    try {
      const id = String(req.params.id || '').trim();
      const incomingSupervisor = String(req.body?.incomingSupervisor || 'سرپرست شیفت تحویل‌گیرنده').trim();
      const updated = await acknowledgeShiftHandover(id, incomingSupervisor);
      ctx.invalidateAllApiReadCache();
      return res.json({
        success: true,
        message: 'تحویل شیفت توسط سرپرست بعدی تایید شد.',
        data: updated,
      });
    } catch (err) {
      return res.status(400).json({
        success: false,
        error: err instanceof Error ? err.message : 'خطا در تایید تحویل شیفت',
      });
    }
  });

  return router;
}
