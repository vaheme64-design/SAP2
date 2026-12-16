import React, { useState, useEffect, useCallback, useMemo } from 'react';
import {
  Scissors,
  Plus,
  Trash2,
  Copy,
  Save,
  Printer,
  Play,
  CheckCircle2,
  AlertTriangle,
  BookmarkCheck,
  Search,
  RefreshCw,
  FileText,
  SlidersHorizontal,
  ExternalLink,
  Sparkles,
  X,
  Edit3,
  Layers,
  Warehouse,
  PackageCheck,
  BarChart3,
  ClipboardCheck,
} from 'lucide-react';
import type { Part } from '../../types/inventory';
import {
  type CuttingProgramDocument,
  type CuttingProgramRow,
  type CuttingProgramStatus,
  type CuttingQcStatus,
  type PartCuttingSpec,
  calculateExactCuttingWeightKg,
  roundCuttingWeightKg,
} from '../../types/cuttingProgram';
import { formatNumber, toPersianDigits } from '../../utils/formatters';
import { formatToJalali } from '../../utils/jalali';
import { JalaliDatePicker } from '../common/JalaliDatePicker';
import { SearchableSelect, type SearchableOption } from '../common/SearchableSelect';
import { FioriMessageStrip } from '../fiori/ui';
import { useErpRouter } from '../../context/RouterContext';
import { getActiveFactoryUser } from '../../utils/userDirectoryStorage';
import { CuttingProgramPrintModal, mapRowsToPrintData } from './CuttingProgramPrintModal';

export const CUTTING_PREFILL_STORAGE_KEY = 'kpims_cutting_prefill_v1';

export interface CuttingProgramPrefillPayload {
  partId?: string;
  partCode?: string;
  partName?: string;
  rawMaterialPartId?: string | null;
  rawMaterialCode?: string;
  rawMaterialName?: string;
  thicknessMm?: number;
  coilWidthMm?: number;
  materialGrade?: string;
  cutDimensionMm?: number | null;
  piecesPerStrip?: number | null;
  targetQty?: number | null;
}

export interface CoilCuttingProgramViewProps {
  parts: Part[];
  onRefreshData?: () => void;
}

interface WarehouseCoilOption {
  id: string;
  coilCode?: string;
  coilNumber: string;
  heatNumber?: string;
  partId?: string;
  partCode?: string;
  partName?: string;
  materialGrade?: string;
  thicknessMm?: number;
  widthMm?: number;
  remainingWeightKg: number;
  initialWeightKg: number;
  warehouseName?: string;
  warehouseLocationCode?: string;
  qualityStatus?: string;
  physicalStatus?: string;
  status?: string;
}

interface OpenMoOption {
  id: string;
  moNumber: string;
  partId: string;
  partCode: string;
  partName: string;
  targetQuantity: number;
  status: string;
}

type CuttingSubView = 'EDITOR' | 'ARCHIVE' | 'SPECS';

const WEEKDAY_FA_BY_JS_DAY: Record<number, string> = {
  0: 'یک‌شنبه',
  1: 'دوشنبه',
  2: 'سه‌شنبه',
  3: 'چهارشنبه',
  4: 'پنج‌شنبه',
  5: 'جمعه',
  6: 'شنبه',
};

function getPersianWeekdayFromIso(isoDate: string): string {
  if (!isoDate) return '';
  const dt = new Date(`${isoDate.slice(0, 10)}T12:00:00`);
  if (Number.isNaN(dt.getTime())) return '';
  return WEEKDAY_FA_BY_JS_DAY[dt.getDay()] || '';
}

const STATUS_META: Record<CuttingProgramStatus, { label: string; cls: string }> = {
  DRAFT: {
    label: 'پیش‌نویس',
    cls: 'bg-[var(--fiori-neutral-bg)] text-[var(--fiori-text-secondary)] border-[var(--fiori-border-default)]',
  },
  ISSUED: {
    label: 'صادرشده به برشکاری',
    cls: 'bg-[var(--fiori-brand-bg)] text-[var(--fiori-brand)] border-[var(--fiori-brand-border)]',
  },
  IN_CUTTING: {
    label: 'در حال برشکاری',
    cls: 'bg-[var(--fiori-critical-bg)] text-[var(--fiori-critical)] border-[var(--fiori-critical-border)]',
  },
  COMPLETED: {
    label: 'تکمیل‌شده',
    cls: 'bg-[var(--fiori-positive-bg)] text-[var(--fiori-positive)] border-[var(--fiori-positive-border)]',
  },
  CANCELLED: {
    label: 'لغوشده',
    cls: 'bg-[var(--fiori-negative-bg)] text-[var(--fiori-negative)] border-[var(--fiori-negative-border)]',
  },
};

const QC_META: Record<CuttingQcStatus, { label: string; cls: string }> = {
  PENDING: { label: 'در انتظار QC', cls: 'text-[var(--fiori-text-muted)]' },
  APPROVED: { label: 'تایید QC', cls: 'text-[var(--fiori-positive)] font-semibold' },
  REJECTED: { label: 'رد QC', cls: 'text-[var(--fiori-negative)] font-semibold' },
};

function createEmptyRow(rowNo: number, seedFrom?: Partial<CuttingProgramRow>): CuttingProgramRow {
  return {
    id: `CUT-ROW-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    rowNo,
    coilId: seedFrom?.coilId ?? null,
    thicknessMm: seedFrom?.thicknessMm ?? 0,
    coilWidthMm: seedFrom?.coilWidthMm ?? 1000,
    coilPackSerial: seedFrom?.coilPackSerial ?? '',
    materialGrade: seedFrom?.materialGrade ?? '',
    rawMaterialCode: seedFrom?.rawMaterialCode ?? '',
    rawMaterialPartId: seedFrom?.rawMaterialPartId ?? null,
    partId: '',
    partCode: '',
    partName: '',
    cutDimensionMm: 0,
    sideCutMm: null,
    sheetCount: 0,
    cutWeightKg: 0,
    piecesPerStrip: null,
    estimatedPartsQty: null,
    qcStatus: 'PENDING',
    actualCutSheets: null,
    manufacturingOrderId: null,
    manufacturingOrderNumber: null,
    manufacturingOrderStatus: null,
  };
}

export const CoilCuttingProgramView: React.FC<CoilCuttingProgramViewProps> = ({
  parts,
  onRefreshData,
}) => {
  const router = useErpRouter();
  const [subView, setSubView] = useState<CuttingSubView>('EDITOR');
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [startingMo, setStartingMo] = useState(false);
  const [issuingWarehouse, setIssuingWarehouse] = useState(false);

  const [programs, setPrograms] = useState<CuttingProgramDocument[]>([]);
  const [partSpecs, setPartSpecs] = useState<Record<string, PartCuttingSpec>>({});
  const [coils, setCoils] = useState<WarehouseCoilOption[]>([]);
  const [openMos, setOpenMos] = useState<OpenMoOption[]>([]);
  const [operators, setOperators] = useState<Array<{ id: string; code?: string; name: string }>>([]);
  const [bomSheetByPartId, setBomSheetByPartId] = useState<
    Record<
      string,
      {
        partId: string;
        partCode: string;
        partName: string;
        materialGrade?: string;
        thicknessMm?: number;
        widthMm?: number;
      }
    >
  >({});

  // Editor state
  const todayIso = useMemo(() => new Date().toISOString().slice(0, 10), []);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [cuttingNumber, setCuttingNumber] = useState<string>('405192');
  const [programDateIso, setProgramDateIso] = useState<string>(todayIso);
  const [dayOfWeekFa, setDayOfWeekFa] = useState<string>(() => getPersianWeekdayFromIso(todayIso));
  const [operatorCode, setOperatorCode] = useState<string>('');
  const [status, setStatus] = useState<CuttingProgramStatus>('ISSUED');
  const [rows, setRows] = useState<CuttingProgramRow[]>(() => [createEmptyRow(1)]);
  const [notes, setNotes] = useState<string>('');
  const [saveDefaultSpecsOnSubmit, setSaveDefaultSpecsOnSubmit] = useState<boolean>(true);

  // Archive search/filter
  const [archiveQuery, setArchiveQuery] = useState('');
  const [archiveStatusFilter, setArchiveStatusFilter] = useState<string>('ALL');

  // Specs catalog editor
  const [specPartId, setSpecPartId] = useState('');
  const [specCutDim, setSpecCutDim] = useState('');
  const [specSideCut, setSpecSideCut] = useState('');
  const [specPiecesPerStrip, setSpecPiecesPerStrip] = useState('');
  const [specRawCode, setSpecRawCode] = useState('');

  // Print preview modal
  const [printDoc, setPrintDoc] = useState<CuttingProgramDocument | null>(null);

  // Banner message
  const [notice, setNotice] = useState<{
    tone: 'success' | 'warning' | 'error' | 'info';
    title: string;
    detail?: string;
  } | null>(null);

  const loadAllData = useCallback(async () => {
    setLoading(true);
    try {
      const [progRes, coilsRes, mosRes, opsRes, readinessRes] = await Promise.all([
        fetch('/api/cutting-programs'),
        fetch('/api/inventory/coils').catch(() => null),
        fetch('/api/wip/manufacturing-orders').catch(() => null),
        fetch('/api/operators').catch(() => null),
        fetch('/api/engineering/readiness').catch(() => null),
      ]);

      if (progRes.ok) {
        const json = await progRes.json();
        const payload = json?.data || {};
        setPrograms(Array.isArray(payload.programs) ? payload.programs : []);
        setPartSpecs(payload.partSpecs && typeof payload.partSpecs === 'object' ? payload.partSpecs : {});
        if (!editingId && payload.nextCuttingNumber) {
          setCuttingNumber(String(payload.nextCuttingNumber));
        }
      }

      if (coilsRes && coilsRes.ok) {
        const cJson = await coilsRes.json();
        const rawCoils = Array.isArray(cJson) ? cJson : Array.isArray(cJson?.data) ? cJson.data : [];
        setCoils(
          rawCoils.map((c: any) => ({
            id: c.id,
            coilCode: c.coilId || c.code || '',
            coilNumber:
              c.coilPackNumber || c.coilId || c.coilNumber || c.serialNumber || c.packNumber || c.code || '',
            heatNumber: c.heatNumber || '',
            partId: c.partId || '',
            partCode: c.partCode || c.materialCode || '',
            partName: c.partName || '',
            materialGrade: c.materialGrade || c.grade || c.alloy || '',
            thicknessMm: Number(c.thicknessMm ?? c.thickness ?? 0) || 0,
            widthMm: Number(c.widthMm ?? c.width ?? 0) || 0,
            remainingWeightKg: Number(c.remainingWeightKg ?? c.currentWeightKg ?? c.weightKg ?? 0) || 0,
            initialWeightKg: Number(c.originalWeightKg ?? c.initialWeightKg ?? c.weightKg ?? 0) || 0,
            warehouseName: c.warehouseName || '',
            warehouseLocationCode: c.warehouseLocationCode || c.locationCode || '',
            qualityStatus: c.qualityStatus || 'AVAILABLE',
            physicalStatus: c.physicalStatus || c.status || 'IN_STOCK',
            status: c.physicalStatus || c.status,
          })),
        );
      }

      if (mosRes && mosRes.ok) {
        const mJson = await mosRes.json();
        const rawMos = Array.isArray(mJson) ? mJson : Array.isArray(mJson?.data) ? mJson.data : [];
        setOpenMos(
          rawMos
            .filter((m: any) => m.status !== 'CANCELLED')
            .map((m: any) => ({
              id: m.id,
              moNumber: m.moNumber,
              partId: m.partId,
              partCode: m.partCode || '',
              partName: m.partName || '',
              targetQuantity: Number(m.targetQuantity ?? m.targetQty ?? 0),
              status: m.status,
            })),
        );
      }

      if (opsRes && opsRes.ok) {
        const oJson = await opsRes.json();
        const rawOps = Array.isArray(oJson) ? oJson : Array.isArray(oJson?.data) ? oJson.data : [];
        setOperators(
          rawOps.map((o: any) => ({
            id: o.id,
            code: o.code || o.personnelCode || o.employeeCode || '',
            name: o.name || o.fullName || '',
          })),
        );
      }

      if (readinessRes && readinessRes.ok) {
        const rJson = await readinessRes.json();
        const items = Array.isArray(rJson?.data?.items) ? rJson.data.items : [];
        const map: Record<
          string,
          {
            partId: string;
            partCode: string;
            partName: string;
            materialGrade?: string;
            thicknessMm?: number;
            widthMm?: number;
          }
        > = {};
        for (const item of items) {
          if (item?.partId && item?.primaryRawMaterial) {
            map[item.partId] = {
              partId: item.primaryRawMaterial.partId || '',
              partCode: item.primaryRawMaterial.partCode || '',
              partName: item.primaryRawMaterial.partName || '',
              materialGrade: item.primaryRawMaterial.materialGrade || '',
              thicknessMm: Number(item.primaryRawMaterial.thicknessMm || 0) || 0,
              widthMm: Number(item.primaryRawMaterial.widthMm || 0) || 0,
            };
          }
        }
        setBomSheetByPartId(map);
      }
    } catch (err) {
      setNotice({
        tone: 'error',
        title: 'خطا در بارگذاری اطلاعات برنامه برشکاری',
        detail: err instanceof Error ? err.message : undefined,
      });
    } finally {
      setLoading(false);
    }
  }, [editingId]);

  useEffect(() => {
    loadAllData();
  }, [loadAllData]);

  // Separate manufactured parts vs raw sheet materials from warehouse catalog
  const manufacturedPartOptions = useMemo<SearchableOption[]>(() => {
    return parts
      .filter(p => p.category !== 'RAW_MATERIAL')
      .map(p => {
        const spec = partSpecs[p.id];
        return {
          value: p.id,
          label: `${p.name} (${p.code})`,
          sublabel: spec
            ? `ابعاد برش پیش‌فرض: ${toPersianDigits(spec.defaultCutDimensionMm)}mm${
                spec.piecesPerStrip ? ` · ${toPersianDigits(spec.piecesPerStrip)} قطعه/برگ` : ''
              }`
            : p.category || undefined,
        };
      });
  }, [parts, partSpecs]);

  const rawMaterialParts = useMemo(
    () =>
      parts.filter(
        p =>
          p.category === 'RAW_MATERIAL' ||
          String(p.name || '').includes('ورق') ||
          String(p.name || '').includes('رول') ||
          String(p.code || '').toUpperCase().startsWith('RM-'),
      ),
    [parts],
  );

  // Live active warehouse coils (remainingWeightKg > 0 & not consumed/scrapped)
  const activeWarehouseCoils = useMemo(() => {
    const selectedIds = new Set(rows.map(r => r.coilId).filter(Boolean));
    return coils.filter(c => {
      if (!c.coilNumber) return false;
      if (selectedIds.has(c.id)) return true;
      const phys = String(c.physicalStatus || '').toUpperCase();
      return c.remainingWeightKg > 0.01 && phys !== 'CONSUMED' && phys !== 'DEPLETED' && phys !== 'SCRAPPED';
    });
  }, [coils, rows]);

  const activeCoilsTotalRemainingKg = useMemo(
    () =>
      Math.round(
        activeWarehouseCoils.reduce((sum, c) => sum + Math.max(0, Number(c.remainingWeightKg || 0)), 0)
      ),
    [activeWarehouseCoils],
  );

  // Build unified Raw Sheet Material catalog (Warehouse catalog + any sheet referenced by active coils)
  const sheetMaterialCatalog = useMemo(() => {
    interface SheetCatalogItem {
      key: string;
      partId: string;
      partCode: string;
      partName: string;
      materialGrade: string;
      thicknessMm: number;
      widthMm: number;
      activeCoils: WarehouseCoilOption[];
      totalRemainingKg: number;
    }

    const byKey = new Map<string, SheetCatalogItem>();
    const codeToKey = new Map<string, string>();

    const normalizeCode = (c?: string) => String(c || '').trim().toLowerCase();

    for (const rm of rawMaterialParts) {
      const key = rm.id;
      const codeNorm = normalizeCode(rm.code);
      const item: SheetCatalogItem = {
        key,
        partId: rm.id,
        partCode: rm.code || '',
        partName: rm.name || rm.code || 'ورق خام',
        materialGrade: (rm as any).materialGrade || (rm as any).alloy || '',
        thicknessMm: Number((rm as any).thicknessMm || (rm as any).thickness || 0) || 0,
        widthMm: Number((rm as any).widthMm || (rm as any).width || 0) || 0,
        activeCoils: [],
        totalRemainingKg: 0,
      };
      byKey.set(key, item);
      if (codeNorm) codeToKey.set(codeNorm, key);
    }

    // Attach active warehouse coils to their parent Sheet item (and auto-register sheet if missing from rawMaterialParts)
    for (const c of activeWarehouseCoils) {
      const codeNorm = normalizeCode(c.partCode);
      let targetKey =
        (c.partId && byKey.has(c.partId) ? c.partId : undefined) ||
        (codeNorm && codeToKey.get(codeNorm));

      if (!targetKey) {
        const matchedCatalogPart =
          (c.partId && parts.find(p => p.id === c.partId)) ||
          (codeNorm && parts.find(p => normalizeCode(p.code) === codeNorm)) ||
          null;
        targetKey = matchedCatalogPart?.id || c.partId || (c.partCode ? `CODE:${c.partCode}` : `COIL_GROUP:${c.id}`);
        const newItem: SheetCatalogItem = {
          key: targetKey,
          partId: matchedCatalogPart?.id || c.partId || '',
          partCode: matchedCatalogPart?.code || c.partCode || '',
          partName:
            matchedCatalogPart?.name ||
            c.partName ||
            `${c.materialGrade || 'ورق'} ${c.thicknessMm || ''}×${c.widthMm || ''}`.trim(),
          materialGrade: c.materialGrade || '',
          thicknessMm: c.thicknessMm || 0,
          widthMm: c.widthMm || 0,
          activeCoils: [],
          totalRemainingKg: 0,
        };
        byKey.set(targetKey, newItem);
        if (codeNorm) codeToKey.set(codeNorm, targetKey);
      }

      const sheet = byKey.get(targetKey)!;
      if (!sheet.activeCoils.some(x => x.id === c.id)) {
        sheet.activeCoils.push(c);
        sheet.totalRemainingKg += Math.max(0, Number(c.remainingWeightKg || 0));
      }
      if (!sheet.materialGrade && c.materialGrade) sheet.materialGrade = c.materialGrade;
      if (!sheet.thicknessMm && c.thicknessMm) sheet.thicknessMm = c.thicknessMm;
      if (!sheet.widthMm && c.widthMm) sheet.widthMm = c.widthMm;
    }

    // Sort: sheets with active coils in stock FIRST (by remaining kg desc), then catalog sheets alphabetically
    return Array.from(byKey.values()).sort((a, b) => {
      if (a.activeCoils.length > 0 && b.activeCoils.length === 0) return -1;
      if (a.activeCoils.length === 0 && b.activeCoils.length > 0) return 1;
      if (b.totalRemainingKg !== a.totalRemainingKg) return b.totalRemainingKg - a.totalRemainingKg;
      return (a.partCode || a.partName).localeCompare(b.partCode || b.partName, 'fa');
    });
  }, [rawMaterialParts, activeWarehouseCoils, parts]);

  // Step 1 Searchable options: Sheet / Material Code & Name (e.g. 110033 — ورق 2*1000)
  const sheetMaterialOptions = useMemo<SearchableOption[]>(() => {
    return sheetMaterialCatalog.map(sheet => {
      const dims =
        sheet.thicknessMm || sheet.widthMm
          ? `${toPersianDigits(sheet.thicknessMm || 0)}×${toPersianDigits(sheet.widthMm || 0)}`
          : '';
      const stockSummary =
        sheet.activeCoils.length > 0
          ? `${toPersianDigits(sheet.activeCoils.length)} کویل‌پک فعال · مانده: ${formatNumber(Math.round(sheet.totalRemainingKg))} kg`
          : 'بدون کویل‌پک فعال در انبار';
      return {
        value: sheet.key,
        label: sheet.partCode ? `${sheet.partCode} — ${sheet.partName}` : sheet.partName,
        sublabel: [stockSummary, sheet.materialGrade, dims].filter(Boolean).join(' · '),
      };
    });
  }, [sheetMaterialCatalog]);

  const resolveSheetForRow = useCallback(
    (row: CuttingProgramRow) => {
      if (row.rawMaterialPartId) {
        const byId = sheetMaterialCatalog.find(
          s => s.key === row.rawMaterialPartId || s.partId === row.rawMaterialPartId,
        );
        if (byId) return byId;
      }
      if (row.rawMaterialCode && row.rawMaterialCode.trim()) {
        const norm = row.rawMaterialCode.trim().toLowerCase();
        const byCode = sheetMaterialCatalog.find(s => s.partCode.trim().toLowerCase() === norm);
        if (byCode) return byCode;
      }
      if (row.coilId) {
        const byCoil = sheetMaterialCatalog.find(s => s.activeCoils.some(c => c.id === row.coilId));
        if (byCoil) return byCoil;
      }
      return null;
    },
    [sheetMaterialCatalog],
  );

  // Step 2: Coil Pack options filtered strictly to the selected Sheet on this row
  const getCoilOptionsForRow = useCallback(
    (row: CuttingProgramRow): { options: SearchableOption[]; matchedSheetCount: number; filteredBySheet: boolean } => {
      const sheet = resolveSheetForRow(row);
      const sourceCoils = sheet
        ? sheet.activeCoils
        : activeWarehouseCoils;

      // Ensure currently selected coil on this row stays visible even if remaining weight reached 0 after issue
      const list = [...sourceCoils];
      if (row.coilId && !list.some(c => c.id === row.coilId)) {
        const current = coils.find(c => c.id === row.coilId);
        if (current) list.unshift(current);
      }

      const options: SearchableOption[] = list.map(c => {
        const qualWarn =
          c.qualityStatus && c.qualityStatus !== 'AVAILABLE' ? ` · ⚠ ${c.qualityStatus}` : '';
        const whLabel = c.warehouseName ? ` · ${c.warehouseName}` : '';
        const heatLabel = c.heatNumber ? ` · ذوب ${c.heatNumber}` : '';
        const sheetTag = !sheet && c.partCode ? ` · کد ${c.partCode}` : '';
        return {
          value: c.id,
          label: `${c.coilNumber} · مانده ${formatNumber(Math.round(c.remainingWeightKg))} kg`,
          sublabel: `از ${formatNumber(Math.round(c.initialWeightKg || c.remainingWeightKg))} kg · ${c.materialGrade || 'ورق'} (${toPersianDigits(c.thicknessMm || 0)}×${toPersianDigits(c.widthMm || 0)})${sheetTag}${heatLabel}${whLabel}${qualWarn}`,
        };
      });

      return {
        options,
        matchedSheetCount: sheet ? sheet.activeCoils.length : activeWarehouseCoils.length,
        filteredBySheet: Boolean(sheet),
      };
    },
    [resolveSheetForRow, activeWarehouseCoils, coils],
  );

  // Consume optional handoff prefill from Engineering Readiness view
  useEffect(() => {
    if (loading || parts.length === 0) return;
    let raw: string | null = null;
    try {
      raw = window.sessionStorage.getItem(CUTTING_PREFILL_STORAGE_KEY);
    } catch {
      return;
    }
    if (!raw) return;
    try {
      window.sessionStorage.removeItem(CUTTING_PREFILL_STORAGE_KEY);
      const prefill = JSON.parse(raw) as CuttingProgramPrefillPayload;
      if (!prefill || (!prefill.partId && !prefill.partCode)) return;

      const part =
        (prefill.partId && parts.find(p => p.id === prefill.partId)) ||
        (prefill.partCode && parts.find(p => p.code === prefill.partCode)) ||
        null;
      const savedSpec = part ? partSpecs[part.id] : undefined;

      const matchedSheet =
        (prefill.rawMaterialPartId &&
          sheetMaterialCatalog.find(
            s => s.partId === prefill.rawMaterialPartId || s.key === prefill.rawMaterialPartId,
          )) ||
        (prefill.rawMaterialCode &&
          sheetMaterialCatalog.find(
            s => s.partCode.trim().toLowerCase() === prefill.rawMaterialCode!.trim().toLowerCase(),
          )) ||
        null;

      const autoCoil = matchedSheet && matchedSheet.activeCoils.length === 1 ? matchedSheet.activeCoils[0] : null;
      const thicknessMm =
        autoCoil?.thicknessMm || matchedSheet?.thicknessMm || prefill.thicknessMm || 0;
      const coilWidthMm =
        autoCoil?.widthMm || matchedSheet?.widthMm || prefill.coilWidthMm || 1000;
      const cutDimensionMm =
        prefill.cutDimensionMm ?? savedSpec?.defaultCutDimensionMm ?? 0;
      const piecesPerStrip =
        prefill.piecesPerStrip ?? savedSpec?.piecesPerStrip ?? null;
      const estimatedSheetCount =
        prefill.targetQty && piecesPerStrip && piecesPerStrip > 0
          ? Math.ceil(prefill.targetQty / piecesPerStrip)
          : 0;
      const exactKg = calculateExactCuttingWeightKg(
        thicknessMm,
        coilWidthMm,
        cutDimensionMm,
        estimatedSheetCount,
      );

      const seededRow: CuttingProgramRow = {
        ...createEmptyRow(1),
        partId: part?.id || prefill.partId || '',
        partCode: part?.code || prefill.partCode || '',
        partName: part?.name || prefill.partName || '',
        rawMaterialPartId: matchedSheet?.partId || prefill.rawMaterialPartId || null,
        rawMaterialCode:
          matchedSheet?.partCode || prefill.rawMaterialCode || savedSpec?.defaultRawMaterialCode || '',
        materialGrade:
          autoCoil?.materialGrade || matchedSheet?.materialGrade || prefill.materialGrade || '',
        thicknessMm,
        coilWidthMm,
        coilId: autoCoil?.id || null,
        coilCode: autoCoil?.coilCode || null,
        coilPackSerial: autoCoil?.coilNumber || '',
        cutDimensionMm,
        sideCutMm: savedSpec?.defaultSideCutMm ?? null,
        piecesPerStrip,
        sheetCount: estimatedSheetCount,
        cutWeightKg: roundCuttingWeightKg(exactKg),
        estimatedPartsQty:
          piecesPerStrip && estimatedSheetCount > 0 ? Math.round(piecesPerStrip * estimatedSheetCount) : null,
      };

      setEditingId(null);
      setSubView('EDITOR');
      setRows([seededRow]);
      setNotice({
        tone: 'info',
        title: `قطعه «${seededRow.partName || seededRow.partCode}» از صفحه آمادگی تولید بارگذاری شد`,
        detail: matchedSheet
          ? `ورق ماده اولیه BOM (${matchedSheet.partCode} — ${matchedSheet.partName}) با ${toPersianDigits(matchedSheet.activeCoils.length)} کویل‌پک فعال آماده انتخاب است.`
          : 'اکنون جنس ورق و کویل‌پک مورد نظر را انتخاب و تعداد برگ برش را وارد کنید.',
      });
    } catch {
      // Ignore malformed prefill payload
    }
  }, [loading, parts, partSpecs, sheetMaterialCatalog]);

  // Live exact total weight calculation + per-coil remaining balance preview
  const liveWeightSummary = useMemo(() => {
    let exactSum = 0;
    const unissuedWeightByCoil = new Map<string, number>();
    const issuedWeightByCoil = new Map<string, number>();

    for (const r of rows) {
      const exactRow = calculateExactCuttingWeightKg(
        r.thicknessMm,
        r.coilWidthMm,
        r.cutDimensionMm,
        r.sheetCount,
      );
      exactSum += exactRow;
      if (r.coilId) {
        if (r.warehouseIssueDocNumber) {
          issuedWeightByCoil.set(r.coilId, (issuedWeightByCoil.get(r.coilId) || 0) + exactRow);
        } else {
          unissuedWeightByCoil.set(r.coilId, (unissuedWeightByCoil.get(r.coilId) || 0) + exactRow);
        }
      }
    }

    const usedCoilIds = Array.from(
      new Set([...unissuedWeightByCoil.keys(), ...issuedWeightByCoil.keys()]),
    );
    const coilAlerts: Array<{ coilNumber: string; requestedKg: number; availableKg: number }> = [];
    const selectedCoilBalances: Array<{
      coilId: string;
      coilNumber: string;
      coilCode?: string;
      materialGrade?: string;
      thicknessMm?: number;
      widthMm?: number;
      warehouseName?: string;
      originalWeightKg: number;
      currentRemainingKg: number;
      unissuedCutKg: number;
      alreadyIssuedKg: number;
      projectedRemainingKg: number;
      isOverAllocated: boolean;
    }> = [];

    for (const coilId of usedCoilIds) {
      const coil = coils.find(c => c.id === coilId);
      if (!coil) continue;
      const unissuedCutKg = Math.round((unissuedWeightByCoil.get(coilId) || 0) * 100) / 100;
      const alreadyIssuedKg = Math.round((issuedWeightByCoil.get(coilId) || 0) * 100) / 100;
      const currentRemainingKg = Math.round(Number(coil.remainingWeightKg || 0) * 100) / 100;
      const projectedRemainingKg = Math.round((currentRemainingKg - unissuedCutKg) * 100) / 100;
      const isOverAllocated = unissuedCutKg > 0 && unissuedCutKg > currentRemainingKg + 0.05;

      selectedCoilBalances.push({
        coilId: coil.id,
        coilNumber: coil.coilNumber,
        coilCode: coil.coilCode,
        materialGrade: coil.materialGrade,
        thicknessMm: coil.thicknessMm,
        widthMm: coil.widthMm,
        warehouseName: coil.warehouseName,
        originalWeightKg: Math.round(Number(coil.initialWeightKg || coil.remainingWeightKg || 0) * 100) / 100,
        currentRemainingKg,
        unissuedCutKg,
        alreadyIssuedKg,
        projectedRemainingKg,
        isOverAllocated,
      });

      if (isOverAllocated) {
        coilAlerts.push({
          coilNumber: coil.coilNumber,
          requestedKg: Math.round(unissuedCutKg),
          availableKg: Math.round(currentRemainingKg),
        });
      }
    }

    return {
      exactTotalKg: Math.round(exactSum * 100) / 100,
      roundedTotalKg: Math.round(exactSum),
      totalSheets: rows.reduce((s, r) => s + (Number(r.sheetCount) || 0), 0),
      coilAlerts,
      selectedCoilBalances,
    };
  }, [rows, coils]);

  const updateRowField = useCallback(
    (rowId: string, updater: (prev: CuttingProgramRow) => CuttingProgramRow) => {
      setRows(prev =>
        prev.map((row, idx) => {
          if (row.id !== rowId) return row;
          const next = updater(row);
          const exactKg = calculateExactCuttingWeightKg(
            next.thicknessMm,
            next.coilWidthMm,
            next.cutDimensionMm,
            next.sheetCount,
          );
          const estimatedPartsQty =
            next.piecesPerStrip && next.piecesPerStrip > 0 && next.sheetCount > 0
              ? Math.round(next.piecesPerStrip * next.sheetCount)
              : null;
          return {
            ...next,
            rowNo: idx + 1,
            cutWeightKg: roundCuttingWeightKg(exactKg),
            estimatedPartsQty,
          };
        }),
      );
    },
    [],
  );

  // Step 1 handler: Select Sheet / Raw Material (e.g. code 110033 / name 2*1000) -> filters Step 2 coils
  const handleSelectSheetMaterial = (rowId: string, sheetKey: string) => {
    if (!sheetKey) {
      updateRowField(rowId, prev => ({
        ...prev,
        rawMaterialPartId: null,
        rawMaterialCode: '',
        coilId: null,
        coilCode: null,
        coilPackSerial: '',
      }));
      return;
    }

    const sheet = sheetMaterialCatalog.find(s => s.key === sheetKey);
    if (!sheet) return;

    updateRowField(rowId, prev => {
      const currentCoilStillValid =
        prev.coilId && sheet.activeCoils.some(c => c.id === prev.coilId);
      const autoSingleCoil =
        !currentCoilStillValid && sheet.activeCoils.length === 1 ? sheet.activeCoils[0] : null;

      return {
        ...prev,
        rawMaterialPartId: sheet.partId || null,
        rawMaterialCode: sheet.partCode || prev.rawMaterialCode,
        materialGrade:
          autoSingleCoil?.materialGrade || sheet.materialGrade || prev.materialGrade || '',
        thicknessMm:
          autoSingleCoil?.thicknessMm || sheet.thicknessMm || prev.thicknessMm,
        coilWidthMm:
          autoSingleCoil?.widthMm || sheet.widthMm || prev.coilWidthMm || 1000,
        coilId: currentCoilStillValid ? prev.coilId : autoSingleCoil ? autoSingleCoil.id : null,
        coilCode: currentCoilStillValid
          ? prev.coilCode
          : autoSingleCoil
            ? autoSingleCoil.coilCode || null
            : null,
        coilPackSerial: currentCoilStillValid
          ? prev.coilPackSerial
          : autoSingleCoil
            ? autoSingleCoil.coilNumber
            : '',
      };
    });
  };

  // Step 2 handler: Select a specific Coil Pack belonging to that Sheet
  const handleSelectCoilPack = (rowId: string, coilId: string) => {
    if (!coilId) {
      updateRowField(rowId, prev => ({
        ...prev,
        coilId: null,
        coilCode: null,
        coilPackSerial: '',
      }));
      return;
    }
    const coil = coils.find(c => c.id === coilId);
    if (!coil) return;

    updateRowField(rowId, prev => ({
      ...prev,
      coilId: coil.id,
      coilCode: coil.coilCode || null,
      coilPackSerial: coil.coilNumber,
      thicknessMm: coil.thicknessMm || prev.thicknessMm,
      coilWidthMm: coil.widthMm || prev.coilWidthMm || 1000,
      materialGrade: coil.materialGrade || prev.materialGrade,
      rawMaterialCode: coil.partCode || prev.rawMaterialCode,
      rawMaterialPartId: coil.partId || prev.rawMaterialPartId,
    }));
  };

  const handleSelectPart = (rowId: string, partId: string) => {
    const part = parts.find(p => p.id === partId);
    if (!part) return;
    const savedSpec = partSpecs[part.id];
    const bomSheet = bomSheetByPartId[part.id];

    // If the row has no sheet chosen yet, auto-link from BOM primary sheet or saved spec rawMaterialCode
    const candidateSheetCode =
      bomSheet?.partCode || savedSpec?.defaultRawMaterialCode || (part as any).rawMaterialCode || '';
    const candidateSheet =
      (bomSheet?.partId && sheetMaterialCatalog.find(s => s.partId === bomSheet.partId)) ||
      (candidateSheetCode &&
        sheetMaterialCatalog.find(
          s => s.partCode.trim().toLowerCase() === candidateSheetCode.trim().toLowerCase(),
        )) ||
      null;

    updateRowField(rowId, prev => {
      const shouldFillSheet = !prev.rawMaterialPartId && !prev.rawMaterialCode && !prev.coilId;
      const autoSingleCoil =
        shouldFillSheet && candidateSheet && candidateSheet.activeCoils.length === 1
          ? candidateSheet.activeCoils[0]
          : null;

      return {
        ...prev,
        partId: part.id,
        partCode: part.code,
        partName: part.name,
        cutDimensionMm: savedSpec?.defaultCutDimensionMm ?? prev.cutDimensionMm,
        sideCutMm: savedSpec?.defaultSideCutMm ?? prev.sideCutMm,
        piecesPerStrip: savedSpec?.piecesPerStrip ?? prev.piecesPerStrip,
        rawMaterialPartId: shouldFillSheet
          ? candidateSheet?.partId || bomSheet?.partId || prev.rawMaterialPartId
          : prev.rawMaterialPartId,
        rawMaterialCode: shouldFillSheet
          ? candidateSheet?.partCode || candidateSheetCode || prev.rawMaterialCode
          : prev.rawMaterialCode,
        materialGrade:
          shouldFillSheet && (autoSingleCoil?.materialGrade || candidateSheet?.materialGrade || bomSheet?.materialGrade)
            ? autoSingleCoil?.materialGrade || candidateSheet?.materialGrade || bomSheet?.materialGrade || prev.materialGrade
            : prev.materialGrade,
        thicknessMm:
          shouldFillSheet && (autoSingleCoil?.thicknessMm || candidateSheet?.thicknessMm || bomSheet?.thicknessMm)
            ? autoSingleCoil?.thicknessMm || candidateSheet?.thicknessMm || bomSheet?.thicknessMm || prev.thicknessMm
            : prev.thicknessMm,
        coilWidthMm:
          shouldFillSheet && (autoSingleCoil?.widthMm || candidateSheet?.widthMm || bomSheet?.widthMm)
            ? autoSingleCoil?.widthMm || candidateSheet?.widthMm || bomSheet?.widthMm || prev.coilWidthMm
            : prev.coilWidthMm,
        coilId: shouldFillSheet && autoSingleCoil ? autoSingleCoil.id : prev.coilId,
        coilCode: shouldFillSheet && autoSingleCoil ? autoSingleCoil.coilCode || null : prev.coilCode,
        coilPackSerial:
          shouldFillSheet && autoSingleCoil ? autoSingleCoil.coilNumber : prev.coilPackSerial,
      };
    });
  };

  const handleAddRow = (copyLastCoil = false) => {
    setRows(prev => {
      const last = prev[prev.length - 1];
      const seed =
        copyLastCoil && last
          ? {
              coilId: last.coilId,
              thicknessMm: last.thicknessMm,
              coilWidthMm: last.coilWidthMm,
              coilPackSerial: last.coilPackSerial,
              materialGrade: last.materialGrade,
              rawMaterialCode: last.rawMaterialCode,
              rawMaterialPartId: last.rawMaterialPartId,
            }
          : undefined;
      return [...prev, createEmptyRow(prev.length + 1, seed)];
    });
  };

  const handleRemoveRow = (rowId: string) => {
    setRows(prev => {
      const filtered = prev.filter(r => r.id !== rowId);
      if (filtered.length === 0) return [createEmptyRow(1)];
      return filtered.map((r, i) => ({ ...r, rowNo: i + 1 }));
    });
  };

  const handleResetNewForm = () => {
    setEditingId(null);
    const maxNum = programs.reduce((acc, p) => {
      const n = Number(String(p.cuttingNumber || '').replace(/[^\d]/g, ''));
      return Number.isFinite(n) && n > acc ? n : acc;
    }, 405191);
    setCuttingNumber(String(maxNum + 1));
    setProgramDateIso(todayIso);
    setDayOfWeekFa(getPersianWeekdayFromIso(todayIso));
    setOperatorCode('');
    setStatus('ISSUED');
    setRows([createEmptyRow(1)]);
    setNotes('');
    setNotice(null);
    setSubView('EDITOR');
  };

  const handleLoadProgramToEditor = (doc: CuttingProgramDocument) => {
    setEditingId(doc.id);
    setCuttingNumber(doc.cuttingNumber);
    setProgramDateIso(doc.programDateIso || todayIso);
    setDayOfWeekFa(doc.dayOfWeekFa || getPersianWeekdayFromIso(doc.programDateIso || todayIso));
    setOperatorCode(doc.operatorCode || '');
    setStatus(doc.status);
    setRows(doc.rows.length > 0 ? doc.rows.map((r, i) => ({ ...r, rowNo: i + 1 })) : [createEmptyRow(1)]);
    setNotes(doc.notes || '');
    setNotice(null);
    setSubView('EDITOR');
  };

  const handleSaveSinglePartSpec = async (row: CuttingProgramRow) => {
    if (!row.partId || !(row.cutDimensionMm > 0)) {
      setNotice({
        tone: 'warning',
        title: 'ابتدا قطعه و ابعاد برش معتبر را وارد کنید',
      });
      return;
    }
    try {
      const res = await fetch(`/api/cutting-specs/${encodeURIComponent(row.partId)}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          partCode: row.partCode,
          partName: row.partName,
          defaultCutDimensionMm: row.cutDimensionMm,
          defaultSideCutMm: row.sideCutMm,
          piecesPerStrip: row.piecesPerStrip,
          defaultRawMaterialCode: row.rawMaterialCode,
        }),
      });
      const json = await res.json();
      if (!res.ok || !json.success) {
        throw new Error(json?.message || 'ذخیره ابعاد پیش‌فرض ناموفق بود');
      }
      if (json.map) setPartSpecs(json.map);
      setNotice({
        tone: 'success',
        title: `ابعاد برش پیش‌فرض (${toPersianDigits(row.cutDimensionMm)} mm) برای «${row.partName}» ذخیره شد`,
        detail: 'از این پس با انتخاب این قطعه در برنامه‌های برشکاری، ابعاد برش به‌طور خودکار بارگذاری می‌شود.',
      });
    } catch (err) {
      setNotice({
        tone: 'error',
        title: 'خطا در ذخیره ابعاد پیش‌فرض',
        detail: err instanceof Error ? err.message : undefined,
      });
    }
  };

  const handleGenerateNotesFromRows = () => {
    const lines: string[] = [];
    for (const r of rows) {
      if (!r.partName && !r.partCode) continue;
      if (r.piecesPerStrip && r.piecesPerStrip > 0 && r.sheetCount > 0) {
        const totalPcs = Math.round(r.piecesPerStrip * r.sheetCount);
        lines.push(
          `هر باند ${r.partName || r.partCode} ${toPersianDigits(r.piecesPerStrip)} قطعه — جمعاً ${formatNumber(totalPcs)} قطعه (${formatNumber(r.sheetCount)} برگ)`,
        );
      } else if (r.sheetCount > 0) {
        lines.push(
          `${r.partName || r.partCode}: ${formatNumber(r.sheetCount)} برگ برش (${formatNumber(Math.round(r.cutWeightKg))} کیلوگرم)`,
        );
      }
    }
    if (lines.length === 0) return;
    setNotes(prev => (prev.trim() ? `${prev.trim()}\n${lines.join('\n')}` : lines.join('\n')));
  };

  const buildCurrentDraftDoc = (): CuttingProgramDocument => ({
    id: editingId || 'PREVIEW',
    cuttingNumber: cuttingNumber.trim() || '405192',
    programDateJalali: formatToJalali(programDateIso),
    programDateIso,
    dayOfWeekFa: dayOfWeekFa || getPersianWeekdayFromIso(programDateIso),
    operatorCode: operatorCode.trim(),
    formCode: 'FR-023-01-1398/03/02',
    status,
    rows,
    totalWeightKg: liveWeightSummary.exactTotalKg,
    notes,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  });

  const handleSaveProgram = async (): Promise<CuttingProgramDocument | null> => {
    const validRows = rows.filter(r => r.partId || r.partName || r.coilPackSerial || r.sheetCount > 0);
    if (validRows.length === 0) {
      setNotice({
        tone: 'warning',
        title: 'حداقل یک ردیف معتبر در جدول برشکاری وارد کنید',
      });
      return null;
    }

    setSaving(true);
    setNotice(null);
    try {
      const user = getActiveFactoryUser();
      const payload = {
        cuttingNumber: cuttingNumber.trim(),
        programDateIso,
        programDateJalali: formatToJalali(programDateIso),
        dayOfWeekFa: dayOfWeekFa || getPersianWeekdayFromIso(programDateIso),
        operatorCode: operatorCode.trim(),
        status,
        rows: validRows,
        notes,
        saveDefaultSpecs: saveDefaultSpecsOnSubmit,
        createdBy: user?.displayName || 'برنامه‌ریزی تولید',
      };

      const url = editingId
        ? `/api/cutting-programs/${encodeURIComponent(editingId)}`
        : '/api/cutting-programs';
      const method = editingId ? 'PUT' : 'POST';

      const res = await fetch(url, {
        method,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const json = await res.json();
      if (!res.ok || !json.success) {
        throw new Error(json?.message || 'ذخیره برنامه برشکاری ناموفق بود');
      }

      const savedDoc = json.data as CuttingProgramDocument;
      setEditingId(savedDoc.id);
      setCuttingNumber(savedDoc.cuttingNumber);
      setRows(savedDoc.rows);
      if (json.partSpecs) setPartSpecs(json.partSpecs);
      setPrograms(prev => {
        const exists = prev.some(p => p.id === savedDoc.id);
        return exists ? prev.map(p => (p.id === savedDoc.id ? savedDoc : p)) : [savedDoc, ...prev];
      });
      setNotice({
        tone: 'success',
        title: json.message || `برنامه برشکاری شماره ${savedDoc.cuttingNumber} ثبت شد`,
        detail: 'در دیتابیس و همگام‌سازی ابری ذخیره شد. اکنون می‌توانید فرم را چاپ کنید یا برای ردیف‌ها دستور تولید (MO) صادر نمایید.',
      });
      return savedDoc;
    } catch (err) {
      setNotice({
        tone: 'error',
        title: 'خطا در ثبت برنامه برشکاری',
        detail: err instanceof Error ? err.message : undefined,
      });
      return null;
    } finally {
      setSaving(false);
    }
  };

  const handleStartProductionForRows = async (targetRowIds?: string[]) => {
    setStartingMo(true);
    setNotice(null);
    try {
      // Save first so latest edits & row IDs exist on server
      const savedDoc = await handleSaveProgram();
      if (!savedDoc) {
        setStartingMo(false);
        return;
      }

      const unlinkedIds = targetRowIds
        ? targetRowIds
        : savedDoc.rows
            .filter(r => !r.manufacturingOrderId && (r.partId || r.partCode))
            .map(r => r.id);

      if (unlinkedIds.length === 0) {
        setNotice({
          tone: 'info',
          title: 'برای تمام ردیف‌های دارای قطعه قبلاً دستور تولید (MO) ثبت شده است',
        });
        setStartingMo(false);
        return;
      }

      const user = getActiveFactoryUser();
      const res = await fetch(
        `/api/cutting-programs/${encodeURIComponent(savedDoc.id)}/start-production`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            rowIds: unlinkedIds,
            createdBy: user?.displayName || 'برنامه‌ریزی برشکاری',
          }),
        },
      );
      const json = await res.json();
      if (!res.ok || !json.success) {
        throw new Error(json?.message || 'صدور دستور تولید برای ردیف‌های برش ناموفق بود');
      }

      const updatedDoc = json.data as CuttingProgramDocument;
      setRows(updatedDoc.rows);
      setPrograms(prev => prev.map(p => (p.id === updatedDoc.id ? updatedDoc : p)));
      setNotice({
        tone: 'success',
        title: json.message,
        detail:
          Array.isArray(json.createdOrders) && json.createdOrders.length > 0
            ? `دستورات صادرشده: ${json.createdOrders.map((o: any) => `${o.moNumber} (${o.partName})`).join(' ، ')}`
            : undefined,
      });
      onRefreshData?.();
      loadAllData();
    } catch (err) {
      setNotice({
        tone: 'error',
        title: 'خطا در شروع تولید / صدور MO',
        detail: err instanceof Error ? err.message : undefined,
      });
    } finally {
      setStartingMo(false);
    }
  };

  const handleIssueToWarehouse = async (targetRowIds?: string[]) => {
    setIssuingWarehouse(true);
    setNotice(null);
    try {
      const savedDoc = await handleSaveProgram();
      if (!savedDoc) {
        setIssuingWarehouse(false);
        return;
      }

      const candidateIds = targetRowIds
        ? targetRowIds
        : savedDoc.rows
            .filter(r => !r.warehouseIssueDocNumber && Number(r.cutWeightKg) > 0)
            .map(r => r.id);

      if (candidateIds.length === 0) {
        setNotice({
          tone: 'info',
          title: 'حواله خروجی انبار (۲۶۱) قبلاً برای همه ردیف‌های دارای وزن ثبت شده است',
        });
        setIssuingWarehouse(false);
        return;
      }

      const user = getActiveFactoryUser();
      const res = await fetch(
        `/api/cutting-programs/${encodeURIComponent(savedDoc.id)}/issue-warehouse`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            rowIds: candidateIds,
            createdByUserId: user?.uid || undefined,
          }),
        },
      );
      const json = await res.json();
      if (!res.ok || !json.success) {
        throw new Error(json?.message || 'ثبت حواله خروجی انبار (۲۶۱) ناموفق بود');
      }

      const updatedDoc = json.data as CuttingProgramDocument;
      setRows(updatedDoc.rows);
      setStatus(updatedDoc.status);
      setPrograms(prev => prev.map(p => (p.id === updatedDoc.id ? updatedDoc : p)));
      setNotice({
        tone: 'success',
        title: json.message || 'حواله خروجی انبار (۲۶۱) با موفقیت ثبت و از مانده رول کسر شد',
        detail:
          Array.isArray(json.issuedDocs) && json.issuedDocs.length > 0
            ? json.issuedDocs
                .map(
                  (d: any) =>
                    `سند ${d.documentNumber} · رول ${d.coilSerial}: کسر ${formatNumber(Math.round(d.totalWeightKg))} kg (مانده جدید: ${formatNumber(Math.round(d.remainingWeightAfterKg ?? 0))} kg)`,
                )
                .join(' | ')
            : undefined,
      });
      onRefreshData?.();
      await loadAllData();
    } catch (err) {
      setNotice({
        tone: 'error',
        title: 'خطا در ثبت خروجی انبار (حواله ۲۶۱)',
        detail: err instanceof Error ? err.message : undefined,
      });
    } finally {
      setIssuingWarehouse(false);
    }
  };

  const handleDeleteProgram = async (doc: CuttingProgramDocument) => {
    try {
      const res = await fetch(`/api/cutting-programs/${encodeURIComponent(doc.id)}`, {
        method: 'DELETE',
      });
      const json = await res.json();
      if (!res.ok || !json.success) throw new Error(json?.message || 'حذف ناموفق بود');
      setPrograms(prev => prev.filter(p => p.id !== doc.id));
      if (editingId === doc.id) handleResetNewForm();
      setNotice({ tone: 'success', title: `برنامه برشکاری ${doc.cuttingNumber} حذف شد.` });
    } catch (err) {
      setNotice({
        tone: 'error',
        title: 'خطا در حذف برنامه برشکاری',
        detail: err instanceof Error ? err.message : undefined,
      });
    }
  };

  const handleSaveSpecCatalogEntry = async () => {
    const cutVal = Number(specCutDim);
    if (!specPartId || !Number.isFinite(cutVal) || cutVal <= 0) {
      setNotice({
        tone: 'warning',
        title: 'لطفاً قطعه و ابعاد برش (میلی‌متر) معتبر وارد کنید',
      });
      return;
    }
    const part = parts.find(p => p.id === specPartId);
    try {
      const res = await fetch(`/api/cutting-specs/${encodeURIComponent(specPartId)}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          partCode: part?.code,
          partName: part?.name,
          defaultCutDimensionMm: cutVal,
          defaultSideCutMm: specSideCut !== '' ? Number(specSideCut) : null,
          piecesPerStrip: specPiecesPerStrip !== '' ? Number(specPiecesPerStrip) : null,
          defaultRawMaterialCode: specRawCode.trim() || null,
        }),
      });
      const json = await res.json();
      if (!res.ok || !json.success) throw new Error(json?.message || 'ذخیره ناموفق بود');
      if (json.map) setPartSpecs(json.map);
      setSpecPartId('');
      setSpecCutDim('');
      setSpecSideCut('');
      setSpecPiecesPerStrip('');
      setSpecRawCode('');
      setNotice({ tone: 'success', title: json.message });
    } catch (err) {
      setNotice({
        tone: 'error',
        title: 'خطا در ذخیره ابعاد پیش‌فرض قطعه',
        detail: err instanceof Error ? err.message : undefined,
      });
    }
  };

  const handleDeleteSpec = async (partId: string) => {
    try {
      const res = await fetch(`/api/cutting-specs/${encodeURIComponent(partId)}`, {
        method: 'DELETE',
      });
      if (res.ok) {
        setPartSpecs(prev => {
          const copy = { ...prev };
          delete copy[partId];
          return copy;
        });
      }
    } catch {
      // ignore
    }
  };

  const filteredPrograms = useMemo(() => {
    const q = archiveQuery.trim().toLowerCase();
    return programs.filter(p => {
      if (archiveStatusFilter !== 'ALL' && p.status !== archiveStatusFilter) return false;
      if (!q) return true;
      const hay = [
        p.cuttingNumber,
        p.programDateJalali,
        p.operatorCode,
        p.notes,
        ...p.rows.map(
          r =>
            `${r.partName} ${r.partCode} ${r.coilPackSerial} ${r.materialGrade} ${r.rawMaterialCode} ${r.manufacturingOrderNumber || ''}`,
        ),
      ]
        .join(' ')
        .toLowerCase();
      return hay.includes(q);
    });
  }, [programs, archiveQuery, archiveStatusFilter]);

  const unlinkedRowsCount = useMemo(
    () => rows.filter(r => !r.manufacturingOrderId && Boolean(r.partId || r.partCode)).length,
    [rows],
  );

  const unissuedWarehouseRows = useMemo(
    () => rows.filter(r => !r.warehouseIssueDocNumber && Number(r.cutWeightKg) > 0),
    [rows],
  );

  const unissuedWarehouseWeightKg = useMemo(
    () =>
      Math.round(
        unissuedWarehouseRows.reduce((sum, r) => sum + Number(r.cutWeightKg || 0), 0) * 100
      ) / 100,
    [unissuedWarehouseRows],
  );

  return (
    <div dir="rtl" className="space-y-3 text-right">
      {/* Top SAP Fiori Horizon Header & Sub-Navigation */}
      <div className="no-print fiori-horizon-card bg-[var(--fiori-bg-surface)] border border-[var(--fiori-border-default)] rounded-[var(--fiori-radius-md)] px-3.5 py-2.5 flex flex-col lg:flex-row lg:items-center justify-between gap-2.5">
        <div className="flex items-center gap-2.5 min-w-0">
          <div className="w-8 h-8 rounded-[var(--fiori-radius-sm)] bg-[var(--fiori-brand-bg)] border border-[var(--fiori-brand-border)] flex items-center justify-center shrink-0">
            <Scissors className="w-4 h-4 text-[var(--fiori-brand)]" />
          </div>
          <div className="min-w-0">
            <div className="flex items-center gap-2 flex-wrap">
              <h2 className="text-sm font-bold text-[var(--fiori-text-primary)]">
                برنامه برشکاری ورق رول و اتصال به دستور تولید (FR-023)
              </h2>
              <span className="fiori-ltr-code text-[10px] font-mono px-1.5 py-0.5 rounded bg-[var(--fiori-bg-subtle)] border border-[var(--fiori-border-subtle)] text-[var(--fiori-text-secondary)]">
                FR-023-01-1398/03/02
              </span>
            </div>
            <p className="text-[11px] text-[var(--fiori-text-secondary)] truncate">
              محاسبه خودکار وزن برش: (ضخامت × عرض رول × ابعاد برش × ۷٫۸۵ × تعداد برگ) ÷ ۱٬۰۰۰٬۰۰۰ · ذخیره ابعاد پیش‌فرض قطعه · صدور مستقیم MO
            </p>
          </div>
        </div>

        <div className="flex items-center gap-1.5 flex-wrap shrink-0">
          <div className="inline-flex items-center bg-[var(--fiori-bg-subtle)] border border-[var(--fiori-border-subtle)] rounded-[var(--fiori-radius-sm)] p-0.5 text-xs">
            <button
              type="button"
              onClick={() => setSubView('EDITOR')}
              className={`px-2.5 py-1 rounded-[var(--fiori-radius-xs)] inline-flex items-center gap-1.5 cursor-pointer transition-colors ${
                subView === 'EDITOR'
                  ? 'bg-white text-[var(--fiori-brand)] font-semibold shadow-xs'
                  : 'text-[var(--fiori-text-secondary)] hover:text-[var(--fiori-text-primary)]'
              }`}
            >
              <FileText className="w-3.5 h-3.5" />
              <span>{editingId ? `ویرایش فرم #${toPersianDigits(cuttingNumber)}` : 'صدور فرم برشکاری'}</span>
            </button>
            <button
              type="button"
              onClick={() => setSubView('ARCHIVE')}
              className={`px-2.5 py-1 rounded-[var(--fiori-radius-xs)] inline-flex items-center gap-1.5 cursor-pointer transition-colors ${
                subView === 'ARCHIVE'
                  ? 'bg-white text-[var(--fiori-brand)] font-semibold shadow-xs'
                  : 'text-[var(--fiori-text-secondary)] hover:text-[var(--fiori-text-primary)]'
              }`}
            >
              <Layers className="w-3.5 h-3.5" />
              <span>بایگانی ({toPersianDigits(programs.length)})</span>
            </button>
            <button
              type="button"
              onClick={() => setSubView('SPECS')}
              className={`px-2.5 py-1 rounded-[var(--fiori-radius-xs)] inline-flex items-center gap-1.5 cursor-pointer transition-colors ${
                subView === 'SPECS'
                  ? 'bg-white text-[var(--fiori-brand)] font-semibold shadow-xs'
                  : 'text-[var(--fiori-text-secondary)] hover:text-[var(--fiori-text-primary)]'
              }`}
            >
              <SlidersHorizontal className="w-3.5 h-3.5" />
              <span>ابعاد برش پیش‌فرض ({toPersianDigits(Object.keys(partSpecs).length)})</span>
            </button>
          </div>

          <button
            type="button"
            onClick={() =>
              router.navigate({
                tab: 'production',
                productionViewMode: 'ERP_WORKBENCH',
                productionModuleTab: 'ENGINEERING_READINESS',
              })
            }
            className="sap-btn-standard px-2.5 py-1.5 text-xs inline-flex items-center gap-1 cursor-pointer"
            title="بررسی قطعات دارای مسیر تولید و BOM تکمیل و شروع مستقیم تولید یا برشکاری"
          >
            <ClipboardCheck className="w-3.5 h-3.5 text-[var(--fiori-positive)]" />
            <span>آمادگی تولید (مسیر و BOM)</span>
          </button>

          <button
            type="button"
            onClick={() => router.navigate({ tab: 'inventory', inventorySubTab: 'CUTTING_REPORT' })}
            className="sap-btn-standard px-2.5 py-1.5 text-xs inline-flex items-center gap-1 cursor-pointer"
            title="مشاهده گزارش برشکاری، حواله‌های ۲۶۱ و مانده رول‌ها در انبار"
          >
            <BarChart3 className="w-3.5 h-3.5 text-[var(--fiori-brand)]" />
            <span>گزارش برش انبار</span>
          </button>

          <button
            type="button"
            onClick={handleResetNewForm}
            className="sap-btn-standard px-2.5 py-1.5 text-xs inline-flex items-center gap-1 cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5 text-[var(--fiori-brand)]" />
            <span>برگه جدید</span>
          </button>
        </div>
      </div>

      {notice && (
        <div className="no-print">
          <FioriMessageStrip
            tone={notice.tone}
            title={notice.title}
            onClose={() => setNotice(null)}
          >
            {notice.detail}
          </FioriMessageStrip>
        </div>
      )}

      {/* ================================================================== */}
      {/* SUB-VIEW 1: CUTTING PROGRAM EDITOR (FR-023)                        */}
      {/* ================================================================== */}
      {subView === 'EDITOR' && (
        <div className="no-print space-y-3">
          {/* Header Fields Card (mirrors FR-023 top bar: روز، تاریخ، کد اپراتور، شماره برش) */}
          <div className="bg-[var(--fiori-bg-surface)] border border-[var(--fiori-border-default)] rounded-[var(--fiori-radius-md)] p-3 shadow-[var(--fiori-shadow-card)]">
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3 text-xs">
              <div>
                <label className="block text-[11px] font-semibold text-[var(--fiori-text-secondary)] mb-1">
                  شماره برش
                </label>
                <input
                  type="text"
                  dir="ltr"
                  value={cuttingNumber}
                  onChange={e => setCuttingNumber(e.target.value)}
                  placeholder="405192"
                  className="fiori-input w-full font-mono font-bold text-center"
                />
              </div>

              <div>
                <label className="block text-[11px] font-semibold text-[var(--fiori-text-secondary)] mb-1">
                  تاریخ برنامه
                </label>
                <JalaliDatePicker
                  value={programDateIso}
                  onChange={iso => {
                    setProgramDateIso(iso);
                    setDayOfWeekFa(getPersianWeekdayFromIso(iso));
                  }}
                />
              </div>

              <div>
                <label className="block text-[11px] font-semibold text-[var(--fiori-text-secondary)] mb-1">
                  روز هفته
                </label>
                <input
                  type="text"
                  value={dayOfWeekFa}
                  onChange={e => setDayOfWeekFa(e.target.value)}
                  placeholder="سه‌شنبه"
                  className="fiori-input w-full"
                />
              </div>

              <div>
                <label className="block text-[11px] font-semibold text-[var(--fiori-text-secondary)] mb-1">
                  کد اپراتور برشکاری
                </label>
                <input
                  type="text"
                  list="cutting-operators-datalist"
                  value={operatorCode}
                  onChange={e => setOperatorCode(e.target.value)}
                  placeholder="مثلاً ۱۰۲۰"
                  className="fiori-input w-full font-mono"
                />
                <datalist id="cutting-operators-datalist">
                  {operators.map(op => (
                    <option key={op.id} value={op.code || op.name}>
                      {op.name}
                    </option>
                  ))}
                </datalist>
              </div>

              <div>
                <label className="block text-[11px] font-semibold text-[var(--fiori-text-secondary)] mb-1">
                  وضعیت برنامه
                </label>
                <select
                  value={status}
                  onChange={e => setStatus(e.target.value as CuttingProgramStatus)}
                  className="fiori-input w-full cursor-pointer"
                >
                  <option value="DRAFT">پیش‌نویس</option>
                  <option value="ISSUED">صادرشده به برشکاری</option>
                  <option value="IN_CUTTING">در حال برشکاری</option>
                  <option value="COMPLETED">تکمیل‌شده</option>
                  <option value="CANCELLED">لغوشده</option>
                </select>
              </div>
            </div>
          </div>

          {/* Live Active Warehouse Coils Strip */}
          <div className="fiori-horizon-card bg-[var(--fiori-bg-surface)] border border-[var(--fiori-border-default)] rounded-[var(--fiori-radius-md)] px-3.5 py-2.5 space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-xs">
                <Warehouse className="w-4 h-4 text-[var(--fiori-brand)] shrink-0" />
                <span className="font-semibold text-[var(--fiori-text-primary)]">
                  اتصال زنده به رول‌های فعال انبار ورق:
                </span>
                <span className="text-[var(--fiori-text-secondary)] tabular-nums">
                  <strong className="font-mono text-[var(--fiori-brand)]">
                    {formatNumber(activeWarehouseCoils.length)}
                  </strong>{' '}
                  رول فعال · مجموع مانده وزنی:{' '}
                  <strong className="font-mono text-[var(--fiori-positive)]">
                    {formatNumber(activeCoilsTotalRemainingKg)} kg
                  </strong>
                </span>
              </div>
              <button
                type="button"
                onClick={loadAllData}
                className="sap-btn-standard px-2 py-1 text-[11px] inline-flex items-center gap-1 cursor-pointer"
                title="به‌روزرسانی لحظه‌ای مانده وزنی رول‌ها از انبار"
              >
                <RefreshCw className={`w-3 h-3 ${loading ? 'animate-spin' : ''}`} />
                <span>به‌روزرسانی مانده رول‌ها</span>
              </button>
            </div>

            {liveWeightSummary.selectedCoilBalances.length > 0 && (
              <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-2.5 pt-2 border-t border-[var(--fiori-border-subtle)]">
                {liveWeightSummary.selectedCoilBalances.map(cb => {
                  const pctRemainingAfter =
                    cb.originalWeightKg > 0
                      ? Math.max(0, Math.min(100, (Math.max(0, cb.projectedRemainingKg) / cb.originalWeightKg) * 100))
                      : 0;
                  return (
                    <div
                      key={cb.coilId}
                      className={`rounded-[var(--fiori-radius-sm)] border p-2.5 text-[11px] space-y-1.5 transition-colors ${
                        cb.isOverAllocated
                          ? 'bg-[var(--fiori-negative-bg)] border-[var(--fiori-negative-border)]'
                          : 'bg-[var(--fiori-bg-subtle)] border-[var(--fiori-border-subtle)]'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div className="font-mono font-semibold text-[var(--fiori-text-primary)] truncate" dir="ltr">
                          {cb.coilNumber}
                        </div>
                        <span className="text-[10px] text-[var(--fiori-text-secondary)] shrink-0">
                          {cb.materialGrade || 'ورق'} · {toPersianDigits(cb.thicknessMm || 0)}×{toPersianDigits(cb.widthMm || 0)}
                        </span>
                      </div>
                      <div className="grid grid-cols-3 gap-1.5 text-center tabular-nums">
                        <div className="bg-white rounded px-1.5 py-1 border border-[var(--fiori-border-subtle)]">
                          <div className="text-[9px] text-[var(--fiori-text-muted)]">مانده فعلی انبار</div>
                          <div className="font-mono font-bold text-[var(--fiori-text-primary)]">
                            {formatNumber(Math.round(cb.currentRemainingKg))} kg
                          </div>
                        </div>
                        <div className="bg-white rounded px-1.5 py-1 border border-[var(--fiori-border-subtle)]">
                          <div className="text-[9px] text-[var(--fiori-text-muted)]">برش این فرم</div>
                          <div className="font-mono font-bold text-[var(--fiori-brand)]">
                            {formatNumber(Math.round(cb.unissuedCutKg + cb.alreadyIssuedKg))} kg
                          </div>
                        </div>
                        <div
                          className={`rounded px-1.5 py-1 border ${
                            cb.isOverAllocated
                              ? 'bg-[#ffe4e4] border-[var(--fiori-negative-border)] text-[var(--fiori-negative)]'
                              : 'bg-[var(--fiori-positive-bg)] border-[var(--fiori-positive-border)] text-[var(--fiori-positive)]'
                          }`}
                        >
                          <div className="text-[9px] opacity-80">مانده پس از کسر</div>
                          <div className="font-mono font-bold">
                            {formatNumber(Math.round(cb.projectedRemainingKg))} kg
                          </div>
                        </div>
                      </div>
                      <div className="h-1.5 w-full rounded-full bg-slate-200 overflow-hidden">
                        <div
                          className={`h-full rounded-full transition-all duration-200 ${
                            cb.isOverAllocated
                              ? 'bg-[var(--fiori-negative)]'
                              : pctRemainingAfter < 20
                                ? 'bg-[var(--fiori-critical)]'
                                : 'bg-[var(--fiori-positive)]'
                          }`}
                          style={{ width: `${pctRemainingAfter}%` }}
                        />
                      </div>
                      {cb.warehouseName && (
                        <div className="flex items-center justify-between text-[10px] text-[var(--fiori-text-muted)]">
                          <span>محل: {cb.warehouseName}</span>
                          <span>وزن اولیه: {formatNumber(Math.round(cb.originalWeightKg))} kg</span>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {/* Coil Over-Allocation Warning */}
          {liveWeightSummary.coilAlerts.length > 0 && (
            <FioriMessageStrip
              tone="warning"
              title="هشدار وزن مصرفی بیش از موجودی باقیمانده رول در انبار"
            >
              {liveWeightSummary.coilAlerts
                .map(
                  a =>
                    `رول ${a.coilNumber}: مجموع وزن برش ${formatNumber(a.requestedKg)} kg بیشتر از باقیمانده ثبت‌شده (${formatNumber(a.availableKg)} kg) است.`,
                )
                .join(' | ')}
            </FioriMessageStrip>
          )}

          {/* Multi-Part Cutting Rows Table */}
          <div className="bg-[var(--fiori-bg-surface)] border border-[var(--fiori-border-default)] rounded-[var(--fiori-radius-md)] shadow-[var(--fiori-shadow-card)] overflow-hidden">
            <div className="px-3.5 py-2 border-b border-[var(--fiori-border-subtle)] bg-[#fafbfc] flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-xs font-bold text-[var(--fiori-text-primary)]">
                <span>ردیف‌های برشکاری رول و قطعات مرتبط</span>
                <span className="text-[11px] font-normal text-[var(--fiori-text-muted)] tabular-nums">
                  ({toPersianDigits(rows.length)} ردیف)
                </span>
              </div>
              <div className="flex items-center gap-1.5 flex-wrap">
                <button
                  type="button"
                  onClick={() => handleAddRow(true)}
                  className="sap-btn-standard px-2.5 py-1 text-[11px] inline-flex items-center gap-1 cursor-pointer"
                  title="افزودن ردیف جدید با کپی خودکار مشخصات رول ورق ردیف قبلی"
                >
                  <Copy className="w-3.5 h-3.5 text-[var(--fiori-brand)]" />
                  <span>افزودن قطعه از همین رول</span>
                </button>
                <button
                  type="button"
                  onClick={() => handleAddRow(false)}
                  className="sap-btn-emphasized px-2.5 py-1 text-[11px] inline-flex items-center gap-1 cursor-pointer"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>ردیف جدید (رول جدید)</span>
                </button>
              </div>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-right text-xs border-collapse min-w-[1180px]">
                <thead>
                  <tr className="bg-[#f3f6f9] border-b border-[var(--fiori-border-default)] text-[11px] text-[var(--fiori-text-secondary)]">
                    <th rowSpan={2} className="px-2 py-2 text-center border-l border-[var(--fiori-border-subtle)] w-10">
                      ردیف
                    </th>
                    <th
                      colSpan={5}
                      className="px-2 py-1.5 text-center border-l border-b border-[var(--fiori-border-subtle)] bg-[#eef5fd] text-[#0057b8] font-bold"
                    >
                      مشخصات رول ورق (از انبار)
                    </th>
                    <th
                      rowSpan={2}
                      className="px-2 py-2 text-center border-l border-[var(--fiori-border-subtle)] min-w-[205px] bg-[#f8fafc] font-bold text-[var(--fiori-text-primary)]"
                    >
                      قطعه مرتبط (کاتالوگ انبار)
                    </th>
                    <th
                      colSpan={4}
                      className="px-2 py-1.5 text-center border-l border-b border-[var(--fiori-border-subtle)] bg-[#eef8f1] text-[#1c6b36] font-bold"
                    >
                      مشخصات برنامه برش
                    </th>
                    <th
                      rowSpan={2}
                      className="px-2 py-2 text-center border-l border-[var(--fiori-border-subtle)] w-28"
                    >
                      تایید QC / برش‌شده
                    </th>
                    <th
                      rowSpan={2}
                      className="px-2 py-2 text-center border-l border-[var(--fiori-border-subtle)] min-w-[145px]"
                    >
                      اتصال به تولید (MO)
                    </th>
                    <th rowSpan={2} className="px-2 py-2 text-center w-10">
                      حذف
                    </th>
                  </tr>
                  <tr className="bg-[#f7f9fb] border-b border-[var(--fiori-border-default)] text-[10px] font-semibold text-[var(--fiori-text-secondary)]">
                    <th className="px-2 py-1.5 text-center border-l border-[var(--fiori-border-subtle)] min-w-[235px]">
                      ۱. کد/نام ورق ← ۲. کویل‌پک (coil pack)
                    </th>
                    <th className="px-1.5 py-1.5 text-center border-l border-[var(--fiori-border-subtle)] w-16">
                      ضخامت (mm)
                    </th>
                    <th className="px-1.5 py-1.5 text-center border-l border-[var(--fiori-border-subtle)] w-20">
                      عرض رول (mm)
                    </th>
                    <th className="px-1.5 py-1.5 text-center border-l border-[var(--fiori-border-subtle)] w-24">
                      جنس ورق
                    </th>
                    <th className="px-1.5 py-1.5 text-center border-l border-[var(--fiori-border-subtle)] w-24">
                      کد مواد اولیه
                    </th>
                    <th className="px-1.5 py-1.5 text-center border-l border-[var(--fiori-border-subtle)] w-28">
                      ابعاد برش (mm)
                    </th>
                    <th className="px-1.5 py-1.5 text-center border-l border-[var(--fiori-border-subtle)] w-20">
                      برش از کنار
                    </th>
                    <th className="px-1.5 py-1.5 text-center border-l border-[var(--fiori-border-subtle)] w-24">
                      تعداد برگ / قطعه
                    </th>
                    <th className="px-2 py-1.5 text-center border-l border-[var(--fiori-border-subtle)] w-24">
                      وزن برش (kg)
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--fiori-border-subtle)] tabular-nums">
                  {rows.map((row, idx) => {
                    const savedSpec = row.partId ? partSpecs[row.partId] : undefined;
                    const isOverriddenFromDefault =
                      savedSpec &&
                      row.cutDimensionMm > 0 &&
                      Math.abs(savedSpec.defaultCutDimensionMm - row.cutDimensionMm) > 0.001;
                    const matchingMos = openMos.filter(
                      m => m.partId === row.partId || (row.partCode && m.partCode === row.partCode),
                    );
                    const matchedSheet = resolveSheetForRow(row);
                    const {
                      options: rowCoilOptions,
                      matchedSheetCount,
                      filteredBySheet,
                    } = getCoilOptionsForRow(row);

                    return (
                      <tr key={row.id} className="hover:bg-[#f8fbff]/70 align-top">
                        {/* Row Number */}
                        <td className="px-2 py-2.5 text-center font-mono font-bold text-[var(--fiori-text-secondary)] border-l border-[var(--fiori-border-subtle)]">
                          {toPersianDigits(idx + 1)}
                        </td>

                        {/* Two-Step Cascading Picker: 1) Sheet Material Code/Name -> 2) Filtered Coil Packs */}
                        <td className="px-2 py-2 border-l border-[var(--fiori-border-subtle)] space-y-1.5">
                          <div>
                            <div className="flex items-center justify-between text-[10px] mb-0.5 px-0.5">
                              <span className="font-semibold text-[#0057b8]">۱. جنس / کد ورق انبار</span>
                              {matchedSheet && (
                                <span
                                  className={`font-mono font-semibold tabular-nums ${
                                    matchedSheetCount > 0
                                      ? 'text-[var(--fiori-positive)]'
                                      : 'text-[var(--fiori-critical)]'
                                  }`}
                                >
                                  {toPersianDigits(matchedSheetCount)} کویل‌پک فعال
                                </span>
                              )}
                            </div>
                            <SearchableSelect
                              options={sheetMaterialOptions}
                              value={matchedSheet?.key || ''}
                              onChange={val => handleSelectSheetMaterial(row.id, val)}
                              placeholder="جستجوی کد یا نام ورق (مثلاً 110033 یا 2*1000)..."
                              allowClear
                            />
                          </div>

                          <div>
                            <div className="flex items-center justify-between text-[10px] mb-0.5 px-0.5">
                              <span className="font-semibold text-[var(--fiori-text-secondary)]">
                                {filteredBySheet
                                  ? `۲. کویل‌پک‌های کد ${matchedSheet?.partCode || 'انتخابی'}`
                                  : '۲. انتخاب کویل‌پک (همه رول‌ها)'}
                              </span>
                              {filteredBySheet && matchedSheetCount === 0 && (
                                <span className="text-[var(--fiori-critical)]">رول فعال ندارد</span>
                              )}
                            </div>
                            <SearchableSelect
                              options={rowCoilOptions}
                              value={row.coilId || ''}
                              onChange={val => handleSelectCoilPack(row.id, val)}
                              placeholder={
                                filteredBySheet
                                  ? matchedSheetCount > 0
                                    ? `انتخاب از ${toPersianDigits(matchedSheetCount)} کویل‌پک این ورق...`
                                    : 'کویل‌پک فعالی برای این ورق موجود نیست'
                                  : 'ابتدا ورق را انتخاب کنید یا رول را بیابید...'
                              }
                              allowClear
                            />
                          </div>

                          <input
                            type="text"
                            dir="ltr"
                            value={row.coilPackSerial}
                            onChange={e =>
                              updateRowField(row.id, prev => ({
                                ...prev,
                                coilPackSerial: e.target.value,
                              }))
                            }
                            placeholder="شماره سریال coil pack (دستی/چاپ)"
                            className="fiori-input w-full font-mono text-[11px] py-1 text-center"
                          />
                          {row.coilId && (() => {
                            const matchedCoil = coils.find(c => c.id === row.coilId);
                            if (!matchedCoil) return null;
                            return (
                              <div className="flex items-center justify-between gap-1 text-[10px] px-1.5 py-0.5 rounded bg-[var(--fiori-bg-subtle)] border border-[var(--fiori-border-subtle)] tabular-nums">
                                <span className="text-[var(--fiori-text-muted)]">مانده انبار:</span>
                                <span
                                  className={`font-mono font-bold ${
                                    matchedCoil.remainingWeightKg < row.cutWeightKg && !row.warehouseIssueDocNumber
                                      ? 'text-[var(--fiori-negative)]'
                                      : 'text-[var(--fiori-positive)]'
                                  }`}
                                >
                                  {formatNumber(Math.round(matchedCoil.remainingWeightKg))} kg
                                </span>
                              </div>
                            );
                          })()}
                        </td>

                        {/* Thickness */}
                        <td className="px-1.5 py-2 border-l border-[var(--fiori-border-subtle)]">
                          <input
                            type="number"
                            step="0.05"
                            min="0"
                            dir="ltr"
                            value={row.thicknessMm || ''}
                            onChange={e =>
                              updateRowField(row.id, prev => ({
                                ...prev,
                                thicknessMm: Number(e.target.value) || 0,
                              }))
                            }
                            placeholder="2"
                            className="fiori-input w-full font-mono text-center py-1"
                          />
                        </td>

                        {/* Coil Width */}
                        <td className="px-1.5 py-2 border-l border-[var(--fiori-border-subtle)]">
                          <input
                            type="number"
                            step="1"
                            min="0"
                            dir="ltr"
                            value={row.coilWidthMm || ''}
                            onChange={e =>
                              updateRowField(row.id, prev => ({
                                ...prev,
                                coilWidthMm: Number(e.target.value) || 0,
                              }))
                            }
                            placeholder="1000"
                            className="fiori-input w-full font-mono text-center py-1"
                          />
                        </td>

                        {/* Material Grade */}
                        <td className="px-1.5 py-2 border-l border-[var(--fiori-border-subtle)]">
                          <input
                            type="text"
                            dir="ltr"
                            value={row.materialGrade}
                            onChange={e =>
                              updateRowField(row.id, prev => ({
                                ...prev,
                                materialGrade: e.target.value,
                              }))
                            }
                            placeholder="DC01A"
                            className="fiori-input w-full font-mono text-center py-1"
                          />
                        </td>

                        {/* Raw Material Code */}
                        <td className="px-1.5 py-2 border-l border-[var(--fiori-border-subtle)]">
                          <input
                            type="text"
                            dir="ltr"
                            value={row.rawMaterialCode}
                            onChange={e =>
                              updateRowField(row.id, prev => ({
                                ...prev,
                                rawMaterialCode: e.target.value,
                              }))
                            }
                            placeholder="4041209"
                            className="fiori-input w-full font-mono text-center py-1"
                          />
                        </td>

                        {/* Related Part */}
                        <td className="px-2 py-2 border-l border-[var(--fiori-border-subtle)] space-y-1">
                          <SearchableSelect
                            options={manufacturedPartOptions}
                            value={row.partId}
                            onChange={val => handleSelectPart(row.id, val)}
                            placeholder="انتخاب قطعه از انبار..."
                            allowClear
                          />
                          {row.partCode && (
                            <div className="flex items-center justify-between text-[10px] text-[var(--fiori-text-muted)] px-0.5">
                              <span className="fiori-ltr-code font-mono">{row.partCode}</span>
                              {savedSpec && (
                                <span className="text-[var(--fiori-positive)] inline-flex items-center gap-0.5">
                                  <BookmarkCheck className="w-3 h-3" />
                                  پیش‌فرض: {toPersianDigits(savedSpec.defaultCutDimensionMm)}
                                </span>
                              )}
                            </div>
                          )}
                        </td>

                        {/* Cut Dimension (mm) */}
                        <td className="px-1.5 py-2 border-l border-[var(--fiori-border-subtle)] space-y-1">
                          <input
                            type="number"
                            step="0.5"
                            min="0"
                            dir="ltr"
                            value={row.cutDimensionMm || ''}
                            onChange={e =>
                              updateRowField(row.id, prev => ({
                                ...prev,
                                cutDimensionMm: Number(e.target.value) || 0,
                              }))
                            }
                            placeholder="333"
                            className={`fiori-input w-full font-mono text-center font-bold py-1 ${
                              isOverriddenFromDefault ? 'border-[var(--fiori-critical)] bg-[#fffbf2]' : ''
                            }`}
                          />
                          {row.partId && row.cutDimensionMm > 0 && (
                            <button
                              type="button"
                              onClick={() => handleSaveSinglePartSpec(row)}
                              className="w-full text-[10px] px-1 py-0.5 rounded border border-[var(--fiori-border-subtle)] hover:border-[var(--fiori-brand)] hover:text-[var(--fiori-brand)] text-[var(--fiori-text-secondary)] cursor-pointer transition-colors"
                              title="ذخیره این ابعاد برش به‌عنوان پیش‌فرض دائمی این قطعه"
                            >
                              {isOverriddenFromDefault ? 'بروزرسانی پیش‌فرض' : 'ثبت پیش‌فرض'}
                            </button>
                          )}
                        </td>

                        {/* Side Cut */}
                        <td className="px-1.5 py-2 border-l border-[var(--fiori-border-subtle)]">
                          <input
                            type="number"
                            step="0.5"
                            min="0"
                            dir="ltr"
                            value={row.sideCutMm ?? ''}
                            onChange={e =>
                              updateRowField(row.id, prev => ({
                                ...prev,
                                sideCutMm: e.target.value === '' ? null : Number(e.target.value),
                              }))
                            }
                            placeholder="—"
                            className="fiori-input w-full font-mono text-center py-1"
                          />
                        </td>

                        {/* Sheet Count + Optional Pieces/Strip */}
                        <td className="px-1.5 py-2 border-l border-[var(--fiori-border-subtle)] space-y-1">
                          <input
                            type="number"
                            step="1"
                            min="0"
                            dir="ltr"
                            value={row.sheetCount || ''}
                            onChange={e =>
                              updateRowField(row.id, prev => ({
                                ...prev,
                                sheetCount: Math.max(0, Math.round(Number(e.target.value) || 0)),
                              }))
                            }
                            placeholder="تعداد برگ"
                            className="fiori-input w-full font-mono text-center font-bold py-1"
                          />
                          <div className="flex items-center gap-1">
                            <input
                              type="number"
                              step="1"
                              min="0"
                              dir="ltr"
                              value={row.piecesPerStrip ?? ''}
                              onChange={e =>
                                updateRowField(row.id, prev => ({
                                  ...prev,
                                  piecesPerStrip:
                                    e.target.value === '' ? null : Math.max(0, Number(e.target.value)),
                                }))
                              }
                              placeholder="قطعه/برگ"
                              title="اختیاری: هر برگ/باند چند قطعه می‌دهد؟"
                              className="fiori-input w-full font-mono text-center text-[10px] py-0.5"
                            />
                          </div>
                          {row.estimatedPartsQty ? (
                            <div className="text-[10px] text-center text-[var(--fiori-brand)] font-semibold">
                              = {formatNumber(row.estimatedPartsQty)} قطعه
                            </div>
                          ) : null}
                        </td>

                        {/* Calculated Cut Weight (kg) */}
                        <td
                          className="px-2 py-2.5 text-center border-l border-[var(--fiori-border-subtle)] bg-[#f4faf6]"
                          title={`فرمول: (${row.thicknessMm} × ${row.coilWidthMm} × ${row.cutDimensionMm} × 7.85 × ${row.sheetCount}) ÷ 1,000,000 = ${row.cutWeightKg} kg`}
                        >
                          <div className="text-sm font-bold font-mono text-[#1c6b36]">
                            {formatNumber(Math.round(row.cutWeightKg))}
                          </div>
                          <div className="text-[10px] text-[var(--fiori-text-muted)] font-mono">
                            {row.cutWeightKg > 0 ? `${toPersianDigits(row.cutWeightKg.toFixed(1))} kg` : '۰ kg'}
                          </div>
                        </td>

                        {/* QC Status & Actual Cut */}
                        <td className="px-1.5 py-2 border-l border-[var(--fiori-border-subtle)] space-y-1">
                          <select
                            value={row.qcStatus}
                            onChange={e =>
                              updateRowField(row.id, prev => ({
                                ...prev,
                                qcStatus: e.target.value as CuttingQcStatus,
                              }))
                            }
                            className="fiori-input w-full text-[10px] py-1 cursor-pointer"
                          >
                            <option value="PENDING">در انتظار QC</option>
                            <option value="APPROVED">تایید QC</option>
                            <option value="REJECTED">رد QC</option>
                          </select>
                          <input
                            type="number"
                            min="0"
                            dir="ltr"
                            value={row.actualCutSheets ?? ''}
                            onChange={e =>
                              updateRowField(row.id, prev => ({
                                ...prev,
                                actualCutSheets:
                                  e.target.value === ''
                                    ? null
                                    : Math.max(0, Math.round(Number(e.target.value) || 0)),
                              }))
                            }
                            placeholder="برش‌شده"
                            className="fiori-input w-full font-mono text-center text-[10px] py-0.5"
                          />
                        </td>

                        {/* Production Start / MO Link */}
                        <td className="px-2 py-2 border-l border-[var(--fiori-border-subtle)] space-y-1">
                          {row.manufacturingOrderNumber ? (
                            <div className="space-y-1">
                              <button
                                type="button"
                                onClick={() =>
                                  router.navigate({
                                    tab: 'production',
                                    productionViewMode: 'ERP_WORKBENCH',
                                    productionModuleTab: 'MANUFACTURING_ORDERS_LIST',
                                    moId: row.manufacturingOrderId || null,
                                  })
                                }
                                className="w-full px-2 py-1 rounded bg-[var(--fiori-brand-bg)] border border-[var(--fiori-brand-border)] text-[var(--fiori-brand)] text-[11px] font-mono font-bold inline-flex items-center justify-center gap-1 hover:bg-[#dceeff] cursor-pointer"
                              >
                                <span>{row.manufacturingOrderNumber}</span>
                                <ExternalLink className="w-3 h-3 shrink-0" />
                              </button>
                              <button
                                type="button"
                                onClick={() =>
                                  updateRowField(row.id, prev => ({
                                    ...prev,
                                    manufacturingOrderId: null,
                                    manufacturingOrderNumber: null,
                                    manufacturingOrderStatus: null,
                                  }))
                                }
                                className="w-full text-[10px] text-[var(--fiori-text-muted)] hover:text-[var(--fiori-negative)] cursor-pointer"
                              >
                                قطع اتصال MO
                              </button>
                            </div>
                          ) : (
                            <div className="space-y-1">
                              {matchingMos.length > 0 && (
                                <select
                                  value=""
                                  onChange={e => {
                                    const chosen = matchingMos.find(m => m.id === e.target.value);
                                    if (!chosen) return;
                                    updateRowField(row.id, prev => ({
                                      ...prev,
                                      manufacturingOrderId: chosen.id,
                                      manufacturingOrderNumber: chosen.moNumber,
                                      manufacturingOrderStatus: chosen.status,
                                    }));
                                  }}
                                  className="fiori-input w-full text-[10px] py-1 cursor-pointer"
                                >
                                  <option value="">اتصال به MO موجود...</option>
                                  {matchingMos.map(m => (
                                    <option key={m.id} value={m.id}>
                                      {m.moNumber} ({formatNumber(m.targetQuantity)})
                                    </option>
                                  ))}
                                </select>
                              )}
                              <button
                                type="button"
                                disabled={!row.partId || startingMo}
                                onClick={() => handleStartProductionForRows([row.id])}
                                className="w-full px-2 py-1 rounded border border-[var(--fiori-positive-border)] bg-[var(--fiori-positive-bg)] text-[var(--fiori-positive)] hover:bg-[#ddf3e4] disabled:opacity-45 text-[10px] font-semibold inline-flex items-center justify-center gap-1 cursor-pointer transition-colors"
                                title="صدور دستور تولید (MO) جدید برای این قطعه با مشخصات همین ردیف برش"
                              >
                                <Play className="w-3 h-3" />
                                <span>شروع تولید (MO)</span>
                              </button>
                            </div>
                          )}

                          {/* Warehouse Goods Issue (MIGO 261) Linkage */}
                          <div className="pt-1 border-t border-[var(--fiori-border-subtle)]">
                            {row.warehouseIssueDocNumber ? (
                              <button
                                type="button"
                                onClick={() => router.traceDocument(row.warehouseIssueDocNumber!)}
                                className="w-full px-1.5 py-1 rounded bg-[var(--fiori-positive-bg)] border border-[var(--fiori-positive-border)] text-[var(--fiori-positive)] text-[10px] font-mono font-semibold inline-flex items-center justify-center gap-1 hover:bg-[#ddf3e4] cursor-pointer"
                                title="مشاهده سند حواله خروج ۲۶۱ در کاردکس انبار"
                              >
                                <CheckCircle2 className="w-3 h-3 shrink-0" />
                                <span className="truncate">{row.warehouseIssueDocNumber}</span>
                              </button>
                            ) : (
                              <button
                                type="button"
                                disabled={!row.coilId || row.cutWeightKg <= 0 || issuingWarehouse || saving}
                                onClick={() => handleIssueToWarehouse([row.id])}
                                className="w-full px-1.5 py-1 rounded border border-[var(--fiori-brand-border)] bg-[var(--fiori-brand-bg)] text-[var(--fiori-brand)] hover:bg-[#dceeff] disabled:opacity-40 text-[10px] font-semibold inline-flex items-center justify-center gap-1 cursor-pointer transition-colors"
                                title={
                                  !row.coilId
                                    ? 'ابتدا یک رول فعال از انبار انتخاب کنید'
                                    : 'ثبت حواله خروج ۲۶۱ و کسر دقیق وزن این ردیف از مانده رول'
                                }
                              >
                                <PackageCheck className="w-3 h-3 shrink-0" />
                                <span>حواله ۲۶۱ انبار</span>
                              </button>
                            )}
                          </div>
                        </td>

                        {/* Delete Row */}
                        <td className="px-2 py-2.5 text-center">
                          <button
                            type="button"
                            onClick={() => handleRemoveRow(row.id)}
                            className="p-1 rounded text-[var(--fiori-text-muted)] hover:text-[var(--fiori-negative)] hover:bg-[var(--fiori-negative-bg)] cursor-pointer transition-colors"
                            title="حذف ردیف"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
                <tfoot>
                  <tr className="bg-[#eef2f6] border-t-2 border-[var(--fiori-border-default)] font-bold text-xs">
                    <td colSpan={9} className="px-3 py-2.5 text-center text-[var(--fiori-text-primary)]">
                      وزن کل رول مصرفه (کیلوگرم) — جمع کل برگ‌ها: {formatNumber(liveWeightSummary.totalSheets)} برگ
                    </td>
                    <td className="px-2 py-2.5 text-center font-mono text-base text-[#1c6b36] bg-[#e2f4e8] border-x border-[var(--fiori-border-default)]">
                      {formatNumber(liveWeightSummary.roundedTotalKg)}
                    </td>
                    <td colSpan={4} className="px-3 py-2.5 text-[11px] font-normal text-[var(--fiori-text-secondary)]">
                      وزن دقیق محاسبه‌شده: <span className="font-mono font-semibold">{toPersianDigits(liveWeightSummary.exactTotalKg.toFixed(2))} kg</span>
                    </td>
                  </tr>
                </tfoot>
              </table>
            </div>
          </div>

          {/* Notes + Action Bar */}
          <div className="bg-[var(--fiori-bg-surface)] border border-[var(--fiori-border-default)] rounded-[var(--fiori-radius-md)] p-3.5 shadow-[var(--fiori-shadow-card)] space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <label className="text-xs font-bold text-[var(--fiori-text-primary)]">
                توضیحات برگه برشکاری (تعداد قطعه در هر باند و نکات خط تولید)
              </label>
              <button
                type="button"
                onClick={handleGenerateNotesFromRows}
                className="sap-btn-standard px-2.5 py-1 text-[11px] inline-flex items-center gap-1 cursor-pointer"
              >
                <Sparkles className="w-3.5 h-3.5 text-[var(--fiori-brand)]" />
                <span>درج خودکار محاسبه قطعات در توضیحات</span>
              </button>
            </div>
            <textarea
              rows={3}
              value={notes}
              onChange={e => setNotes(e.target.value)}
              placeholder="مثال: هر باند قلکی ۷ قطعه — ۶۸۶۰ قطعه | هر باند مکمل آن ۱۰ قطعه — ۳۹۴۰ قطعه..."
              className="fiori-input w-full text-xs leading-relaxed"
            />

            <div className="pt-2 border-t border-[var(--fiori-border-subtle)] flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
              <label className="inline-flex items-center gap-2 text-xs text-[var(--fiori-text-secondary)] cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={saveDefaultSpecsOnSubmit}
                  onChange={e => setSaveDefaultSpecsOnSubmit(e.target.checked)}
                  className="rounded border-[var(--fiori-border-input)]"
                />
                <span>ابعاد برش هر قطعه در صورت جدید بودن به‌عنوان پیش‌فرض ذخیره شود</span>
              </label>

              <div className="flex items-center gap-2 flex-wrap">
                <button
                  type="button"
                  onClick={() => setPrintDoc(buildCurrentDraftDoc())}
                  className="sap-btn-standard px-3 py-1.5 text-xs inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <Printer className="w-3.5 h-3.5 text-[var(--fiori-brand)]" />
                  <span>پیش‌نمایش و چاپ فرم (FR-023)</span>
                </button>

                {unissuedWarehouseRows.length > 0 && (
                  <button
                    type="button"
                    disabled={issuingWarehouse || saving || liveWeightSummary.coilAlerts.length > 0}
                    onClick={() => handleIssueToWarehouse()}
                    className="fiori-btn-positive px-3 py-1.5 text-xs inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                    title="ثبت سند رسمی خروجی انبار (حواله ۲۶۱) به وزن دقیق برشکاری و کسر از مانده رول‌های انبار"
                  >
                    <PackageCheck className="w-3.5 h-3.5" />
                    <span>
                      {issuingWarehouse
                        ? 'در حال ثبت حواله ۲۶۱...'
                        : `ثبت خروجی انبار (حواله ۲۶۱ · ${formatNumber(Math.round(unissuedWarehouseWeightKg))} kg)`}
                    </span>
                  </button>
                )}

                {unlinkedRowsCount > 0 && (
                  <button
                    type="button"
                    disabled={startingMo || saving}
                    onClick={() => handleStartProductionForRows()}
                    className="sap-btn-standard px-3 py-1.5 text-xs inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                  >
                    <Play className="w-3.5 h-3.5 text-[var(--fiori-positive)]" />
                    <span>
                      {startingMo
                        ? 'در حال صدور MO...'
                        : `شروع تولید (${toPersianDigits(unlinkedRowsCount)} MO)`}
                    </span>
                  </button>
                )}

                <button
                  type="button"
                  disabled={saving}
                  onClick={() => handleSaveProgram()}
                  className="sap-btn-emphasized px-4 py-1.5 text-xs inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                >
                  <Save className="w-3.5 h-3.5" />
                  <span>{saving ? 'در حال ذخیره...' : editingId ? 'بروزرسانی برنامه برش' : 'ثبت برنامه برشکاری'}</span>
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ================================================================== */}
      {/* SUB-VIEW 2: ARCHIVE OF SAVED CUTTING PROGRAMS                      */}
      {/* ================================================================== */}
      {subView === 'ARCHIVE' && (
        <div className="no-print bg-[var(--fiori-bg-surface)] border border-[var(--fiori-border-default)] rounded-[var(--fiori-radius-md)] shadow-[var(--fiori-shadow-card)] overflow-hidden">
          <div className="p-3 border-b border-[var(--fiori-border-subtle)] flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 flex-wrap flex-1 min-w-[240px]">
              <div className="relative flex-1 max-w-sm">
                <Search className="w-3.5 h-3.5 text-[var(--fiori-text-muted)] absolute right-2.5 top-2" />
                <input
                  type="text"
                  value={archiveQuery}
                  onChange={e => setArchiveQuery(e.target.value)}
                  placeholder="جستجوی شماره برش، شماره رول، قطعه یا MO..."
                  className="fiori-input w-full pr-8"
                />
              </div>
              <select
                value={archiveStatusFilter}
                onChange={e => setArchiveStatusFilter(e.target.value)}
                className="fiori-input cursor-pointer"
              >
                <option value="ALL">همه وضعیت‌ها</option>
                <option value="DRAFT">پیش‌نویس</option>
                <option value="ISSUED">صادرشده</option>
                <option value="IN_CUTTING">در حال برش</option>
                <option value="COMPLETED">تکمیل‌شده</option>
              </select>
            </div>
            <button
              type="button"
              onClick={loadAllData}
              className="sap-btn-standard px-2.5 py-1.5 text-xs inline-flex items-center gap-1 cursor-pointer"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
              <span>بروزرسانی</span>
            </button>
          </div>

          {filteredPrograms.length === 0 ? (
            <div className="p-8 text-center text-xs text-[var(--fiori-text-muted)] space-y-2">
              <div>هنوز برنامه برشکاری ثبت نشده است.</div>
              <button
                type="button"
                onClick={handleResetNewForm}
                className="sap-btn-emphasized px-3 py-1.5 text-xs inline-flex items-center gap-1 cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>ثبت اولین برنامه برشکاری ورق رول</span>
              </button>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="sap-table-compact w-full text-right text-xs">
                <thead className="bg-[#f5f7fa] border-b border-[var(--fiori-border-default)] text-[var(--fiori-text-secondary)]">
                  <tr>
                    <th className="px-3 py-2">شماره برش</th>
                    <th className="px-3 py-2">تاریخ / روز</th>
                    <th className="px-3 py-2">اپراتور</th>
                    <th className="px-3 py-2">قطعات و رول‌ها</th>
                    <th className="px-3 py-2 text-center">وزن کل (kg)</th>
                    <th className="px-3 py-2">دستورات ساخت متصل</th>
                    <th className="px-3 py-2 text-center">وضعیت</th>
                    <th className="px-3 py-2 text-center">عملیات</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--fiori-border-subtle)] tabular-nums">
                  {filteredPrograms.map(doc => {
                    const st = STATUS_META[doc.status] || STATUS_META.ISSUED;
                    const linkedMos = doc.rows.filter(r => r.manufacturingOrderNumber);
                    return (
                      <tr key={doc.id} className="hover:bg-[#f7fbff]">
                        <td className="px-3 py-2 font-mono font-bold text-[var(--fiori-brand)]">
                          {toPersianDigits(doc.cuttingNumber)}
                        </td>
                        <td className="px-3 py-2 whitespace-nowrap">
                          <div className="font-mono">{toPersianDigits(doc.programDateJalali)}</div>
                          <div className="text-[10px] text-[var(--fiori-text-muted)]">{doc.dayOfWeekFa}</div>
                        </td>
                        <td className="px-3 py-2 font-mono">{toPersianDigits(doc.operatorCode || '—')}</td>
                        <td className="px-3 py-2">
                          <div className="space-y-0.5">
                            {doc.rows.slice(0, 3).map(r => (
                              <div key={r.id} className="text-[11px] flex items-center gap-1.5">
                                <span className="font-semibold text-[var(--fiori-text-primary)]">
                                  {r.partName || r.partCode || '—'}
                                </span>
                                <span className="text-[10px] text-[var(--fiori-text-muted)] font-mono">
                                  ({toPersianDigits(r.thicknessMm)}×{toPersianDigits(r.coilWidthMm)}×{toPersianDigits(r.cutDimensionMm)} · {formatNumber(r.sheetCount)} برگ)
                                </span>
                              </div>
                            ))}
                            {doc.rows.length > 3 && (
                              <div className="text-[10px] text-[var(--fiori-brand)]">
                                + {toPersianDigits(doc.rows.length - 3)} ردیف دیگر
                              </div>
                            )}
                          </div>
                        </td>
                        <td className="px-3 py-2 text-center font-mono font-bold text-[#1c6b36]">
                          {formatNumber(Math.round(doc.totalWeightKg))}
                        </td>
                        <td className="px-3 py-2">
                          {linkedMos.length > 0 ? (
                            <div className="flex flex-wrap gap-1">
                              {linkedMos.map(r => (
                                <button
                                  key={r.id}
                                  type="button"
                                  onClick={() =>
                                    router.navigate({
                                      tab: 'production',
                                      productionViewMode: 'ERP_WORKBENCH',
                                      productionModuleTab: 'MANUFACTURING_ORDERS_LIST',
                                      moId: r.manufacturingOrderId || null,
                                    })
                                  }
                                  className="px-1.5 py-0.5 rounded bg-[var(--fiori-brand-bg)] border border-[var(--fiori-brand-border)] text-[var(--fiori-brand)] font-mono text-[10px] font-semibold cursor-pointer hover:underline"
                                >
                                  {r.manufacturingOrderNumber}
                                </button>
                              ))}
                            </div>
                          ) : (
                            <span className="text-[10px] text-[var(--fiori-text-muted)]">بدون MO</span>
                          )}
                        </td>
                        <td className="px-3 py-2 text-center space-y-1">
                          <span className={`inline-block px-2 py-0.5 rounded border text-[10px] font-semibold ${st.cls}`}>
                            {st.label}
                          </span>
                          {(() => {
                            const issueNums = Array.from(
                              new Set(
                                doc.rows
                                  .map(r => r.warehouseIssueDocNumber)
                                  .filter((x): x is string => Boolean(x))
                              )
                            );
                            if (issueNums.length === 0) return null;
                            return (
                              <div className="flex flex-wrap justify-center gap-1">
                                {issueNums.map(num => (
                                  <button
                                    key={num}
                                    type="button"
                                    onClick={() => router.traceDocument(num)}
                                    className="px-1.5 py-0.5 rounded bg-[var(--fiori-positive-bg)] border border-[var(--fiori-positive-border)] text-[var(--fiori-positive)] font-mono text-[9.5px] font-semibold cursor-pointer hover:underline"
                                    title="مشاهده حواله خروجی ۲۶۱ در کاردکس انبار"
                                  >
                                    ۲۶۱: {num}
                                  </button>
                                ))}
                              </div>
                            );
                          })()}
                        </td>
                        <td className="px-3 py-2">
                          <div className="flex items-center justify-center gap-1">
                            <button
                              type="button"
                              onClick={() => handleLoadProgramToEditor(doc)}
                              className="sap-btn-standard px-2 py-1 text-[11px] inline-flex items-center gap-1 cursor-pointer"
                              title="ویرایش و مدیریت ردیف‌ها"
                            >
                              <Edit3 className="w-3 h-3" />
                              <span>ویرایش</span>
                            </button>
                            <button
                              type="button"
                              onClick={() => setPrintDoc(doc)}
                              className="sap-btn-standard px-2 py-1 text-[11px] inline-flex items-center gap-1 cursor-pointer"
                              title="چاپ فرم FR-023"
                            >
                              <Printer className="w-3 h-3 text-[var(--fiori-brand)]" />
                            </button>
                            <button
                              type="button"
                              onClick={() => handleDeleteProgram(doc)}
                              className="p-1 rounded text-[var(--fiori-text-muted)] hover:text-[var(--fiori-negative)] hover:bg-[var(--fiori-negative-bg)] cursor-pointer"
                              title="حذف"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* ================================================================== */}
      {/* SUB-VIEW 3: SAVED PER-PART DEFAULT CUTTING SPECS CATALOG           */}
      {/* ================================================================== */}
      {subView === 'SPECS' && (
        <div className="no-print space-y-3">
          <div className="bg-[var(--fiori-bg-surface)] border border-[var(--fiori-border-default)] rounded-[var(--fiori-radius-md)] p-3.5 shadow-[var(--fiori-shadow-card)] space-y-3">
            <div>
              <h3 className="text-xs font-bold text-[var(--fiori-text-primary)]">
                تعریف یک‌باره ابعاد برش پیش‌فرض هر قطعه
              </h3>
              <p className="text-[11px] text-[var(--fiori-text-secondary)] mt-0.5">
                با ثبت ابعاد برش هر قطعه در این جدول، هر زمان در فرم برشکاری آن قطعه را انتخاب کنید، ابعاد برش و تعداد قطعه در هر برگ به‌طور خودکار پر می‌شود (و همچنان در هر فرم قابل کم یا زیاد کردن است).
              </p>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-2.5 items-end text-xs">
              <div className="lg:col-span-2">
                <label className="block text-[11px] font-semibold text-[var(--fiori-text-secondary)] mb-1">
                  قطعه (از کاتالوگ انبار)
                </label>
                <SearchableSelect
                  options={manufacturedPartOptions}
                  value={specPartId}
                  onChange={setSpecPartId}
                  placeholder="انتخاب قطعه..."
                />
              </div>
              <div>
                <label className="block text-[11px] font-semibold text-[var(--fiori-text-secondary)] mb-1">
                  ابعاد برش (mm) *
                </label>
                <input
                  type="number"
                  step="0.5"
                  min="0"
                  dir="ltr"
                  value={specCutDim}
                  onChange={e => setSpecCutDim(e.target.value)}
                  placeholder="333"
                  className="fiori-input w-full font-mono text-center"
                />
              </div>
              <div>
                <label className="block text-[11px] font-semibold text-[var(--fiori-text-secondary)] mb-1">
                  برش از کنار (mm)
                </label>
                <input
                  type="number"
                  step="0.5"
                  min="0"
                  dir="ltr"
                  value={specSideCut}
                  onChange={e => setSpecSideCut(e.target.value)}
                  placeholder="اختیاری"
                  className="fiori-input w-full font-mono text-center"
                />
              </div>
              <div>
                <label className="block text-[11px] font-semibold text-[var(--fiori-text-secondary)] mb-1">
                  تعداد قطعه در هر برگ
                </label>
                <input
                  type="number"
                  step="1"
                  min="1"
                  dir="ltr"
                  value={specPiecesPerStrip}
                  onChange={e => setSpecPiecesPerStrip(e.target.value)}
                  placeholder="مثلاً 7"
                  className="fiori-input w-full font-mono text-center"
                />
              </div>
              <div>
                <button
                  type="button"
                  onClick={handleSaveSpecCatalogEntry}
                  className="sap-btn-emphasized w-full px-3 py-1.5 text-xs inline-flex items-center justify-center gap-1.5 cursor-pointer"
                >
                  <BookmarkCheck className="w-3.5 h-3.5" />
                  <span>ذخیره ابعاد پیش‌فرض</span>
                </button>
              </div>
            </div>
          </div>

          <div className="bg-[var(--fiori-bg-surface)] border border-[var(--fiori-border-default)] rounded-[var(--fiori-radius-md)] shadow-[var(--fiori-shadow-card)] overflow-hidden">
            <div className="overflow-x-auto">
              <table className="sap-table-compact w-full text-right text-xs">
                <thead className="bg-[#f5f7fa] border-b border-[var(--fiori-border-default)] text-[var(--fiori-text-secondary)]">
                  <tr>
                    <th className="px-3 py-2">کد قطعه</th>
                    <th className="px-3 py-2">نام قطعه</th>
                    <th className="px-3 py-2 text-center">ابعاد برش پیش‌فرض (mm)</th>
                    <th className="px-3 py-2 text-center">برش از کنار (mm)</th>
                    <th className="px-3 py-2 text-center">تعداد قطعه در هر برگ</th>
                    <th className="px-3 py-2 text-center">کد ورق پیش‌فرض</th>
                    <th className="px-3 py-2 text-center">حذف</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--fiori-border-subtle)] tabular-nums">
                  {Object.values(partSpecs).length === 0 ? (
                    <tr>
                      <td colSpan={7} className="px-4 py-6 text-center text-[var(--fiori-text-muted)]">
                        هنوز ابعاد برش پیش‌فرضی ذخیره نشده است. از فرم بالا یا مستقیماً از جدول برشکاری ثبت کنید.
                      </td>
                    </tr>
                  ) : (
                    Object.values(partSpecs).map(sp => (
                      <tr key={sp.partId} className="hover:bg-[#f7fbff]">
                        <td className="px-3 py-2 font-mono font-semibold text-[var(--fiori-brand)]">
                          {sp.partCode}
                        </td>
                        <td className="px-3 py-2 font-semibold text-[var(--fiori-text-primary)]">
                          {sp.partName}
                        </td>
                        <td className="px-3 py-2 text-center font-mono font-bold text-[#1c6b36]">
                          {toPersianDigits(sp.defaultCutDimensionMm)}
                        </td>
                        <td className="px-3 py-2 text-center font-mono">
                          {sp.defaultSideCutMm != null ? toPersianDigits(sp.defaultSideCutMm) : '—'}
                        </td>
                        <td className="px-3 py-2 text-center font-mono">
                          {sp.piecesPerStrip != null ? toPersianDigits(sp.piecesPerStrip) : '—'}
                        </td>
                        <td className="px-3 py-2 text-center font-mono">
                          {sp.defaultRawMaterialCode || '—'}
                        </td>
                        <td className="px-3 py-2 text-center">
                          <button
                            type="button"
                            onClick={() => handleDeleteSpec(sp.partId)}
                            className="p-1 text-[var(--fiori-text-muted)] hover:text-[var(--fiori-negative)] cursor-pointer"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* ================================================================== */}
      {/* EXACT A4 LANDSCAPE PRINTABLE FACTORY SHEET MODAL (FR-023)          */}
      {/* ================================================================== */}
      <CuttingProgramPrintModal
        isOpen={Boolean(printDoc)}
        onClose={() => setPrintDoc(null)}
        data={printDoc ? mapRowsToPrintData(printDoc) : null}
      />
    </div>
  );
};
