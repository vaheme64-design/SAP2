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
import type { Part, Routing, OperationStep } from '../../types/inventory';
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
import { CoilSlittingOptimizerModal } from './CoilSlittingOptimizerModal';
import {
  getPartShopFloorAlias,
  resolvePartDisplayName,
  usePartDisplayMode,
} from '../../utils/partNameDisplay';
import { PartDisplayModeToggle } from '../common/PartDisplayModeToggle';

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
  sideCutMm?: number | null;
  piecesPerStrip?: number | null;
  targetQty?: number | null;
  // Universal MO & Pre-Loaded Coil linkage
  manufacturingOrderId?: string | null;
  manufacturingOrderNumber?: string | null;
  manufacturingOrderStatus?: string | null;
  coilId?: string | null;
  coilCode?: string | null;
  coilPackSerial?: string | null;
  warehouseIssueDocId?: string | null;
  warehouseIssueDocNumber?: string | null;
  warehouseIssuedWeightKg?: number | null;
  materialAlreadyIssuedOnMo?: boolean;
  // Routing Cutting Process linkage
  routingStepNumber?: number | null;
  routingStepCode?: string | null;
  routingStepName?: string | null;
  cuttingRole?: 'PRIMARY_MATERIAL_CUT' | 'SECONDARY_SUB_CUT';
  consumesRawMaterial?: boolean;
  sourceLabel?: string;
}

export interface CoilCuttingProgramViewProps {
  parts: Part[];
  routings?: Routing[];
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

interface MoIssuedMaterialSummaryItem {
  documentId: string;
  documentNumber: string;
  postedAt: string | null;
  partId: string;
  partCode: string;
  partName: string;
  quantity: number;
  weightKg: number;
  unitCode: string;
  coilId: string | null;
  coilCode: string | null;
  coilPackSerial: string | null;
  thicknessMm: number | null;
  widthMm: number | null;
  materialGrade: string | null;
}

interface MoMaterialLoadOverview {
  moId: string;
  moNumber: string;
  partId: string;
  partCode: string;
  partName: string;
  targetQuantity: number;
  status: string;
  totalIssuedWeightKg: number;
  issuedItems: MoIssuedMaterialSummaryItem[];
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
    routingStepNumber: null,
    routingStepCode: null,
    routingStepName: null,
    cuttingRole: 'PRIMARY_MATERIAL_CUT',
    consumesRawMaterial: true,
    materialAlreadyIssuedOnMo: false,
  };
}

export const CoilCuttingProgramView: React.FC<CoilCuttingProgramViewProps> = ({
  parts,
  routings: propRoutings,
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
  const [isSlittingOptimizerOpen, setIsSlittingOptimizerOpen] = useState(false);
  const [openMos, setOpenMos] = useState<OpenMoOption[]>([]);
  const [moMaterialLoads, setMoMaterialLoads] = useState<MoMaterialLoadOverview[]>([]);
  const [fetchedRoutings, setFetchedRoutings] = useState<Routing[]>([]);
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

  const effectiveRoutings = useMemo(
    () => (propRoutings && propRoutings.length > 0 ? propRoutings : fetchedRoutings),
    [propRoutings, fetchedRoutings],
  );

  // Editor state
  const { mode: partDisplayMode } = usePartDisplayMode();
  const todayIso = useMemo(() => new Date().toISOString().slice(0, 10), []);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [cuttingNumber, setCuttingNumber] = useState<string>('405192');
  const [suggestedNextCuttingNumber, setSuggestedNextCuttingNumber] = useState<string>('405192');
  const [lastCuttingSequenceMeta, setLastCuttingSequenceMeta] = useState<{
    lastCuttingNumber?: string;
    lastMoNumber?: string;
  } | null>(null);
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
      const [progRes, coilsRes, mosRes, opsRes, readinessRes, routingsRes] = await Promise.all([
        fetch('/api/cutting-programs'),
        fetch('/api/inventory/coils').catch(() => null),
        fetch('/api/wip/manufacturing-orders').catch(() => null),
        fetch('/api/operators').catch(() => null),
        fetch('/api/engineering/readiness').catch(() => null),
        propRoutings && propRoutings.length > 0 ? Promise.resolve(null) : fetch('/api/routings').catch(() => null),
      ]);

      if (progRes.ok) {
        const json = await progRes.json();
        const payload = json?.data || {};
        setPrograms(Array.isArray(payload.programs) ? payload.programs : []);
        setPartSpecs(payload.partSpecs && typeof payload.partSpecs === 'object' ? payload.partSpecs : {});
        setMoMaterialLoads(Array.isArray(payload.moMaterialLoads) ? payload.moMaterialLoads : []);
        if (payload.nextCuttingNumber) {
          setSuggestedNextCuttingNumber(String(payload.nextCuttingNumber));
          if (!editingId) {
            setCuttingNumber(String(payload.nextCuttingNumber));
          }
        }
        if (payload.lastCuttingNumber || payload.sequenceMeta) {
          setLastCuttingSequenceMeta({
            lastCuttingNumber: payload.lastCuttingNumber
              ? String(payload.lastCuttingNumber)
              : payload.sequenceMeta?.lastCuttingNumber
                ? String(payload.sequenceMeta.lastCuttingNumber)
                : undefined,
            lastMoNumber: payload.sequenceMeta?.lastMoNumber || undefined,
          });
        }
      }

      if (routingsRes && routingsRes.ok) {
        const rtJson = await routingsRes.json();
        const rawRt = Array.isArray(rtJson) ? rtJson : Array.isArray(rtJson?.data) ? rtJson.data : [];
        setFetchedRoutings(rawRt);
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
        const displayTitle = resolvePartDisplayName(
          { partId: p.id, partCode: p.code, partName: p.name, shopFloorAlias: p.shopFloorAlias },
          partDisplayMode,
        );
        const alias = getPartShopFloorAlias({ partId: p.id, partCode: p.code, shopFloorAlias: p.shopFloorAlias });
        const aliasSub = alias && partDisplayMode === 'OFFICIAL' ? `مستعار کارگاهی: ${alias}` : '';
        const officialSub = alias && partDisplayMode === 'ALIAS' ? `نام رسمی: ${p.name}` : '';
        const specSub = spec
          ? `ابعاد برش پیش‌فرض: ${toPersianDigits(spec.defaultCutDimensionMm)}mm${
              spec.piecesPerStrip ? ` · ${toPersianDigits(spec.piecesPerStrip)} قطعه/برگ` : ''
            }`
          : '';
        return {
          value: p.id,
          label: `${displayTitle} (${p.code})`,
          sublabel: [aliasSub || officialSub, specSub || (!alias ? p.category : '')].filter(Boolean).join(' · ') || undefined,
        };
      });
  }, [parts, partSpecs, partDisplayMode]);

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

  // Map of coils already allocated/loaded onto open MOs (so fully-allocated coils stay visible for cutting!)
  const moAllocatedCoilMap = useMemo(() => {
    const map = new Map<
      string,
      { moId: string; moNumber: string; documentId: string; documentNumber: string; weightKg: number }
    >();
    for (const mo of moMaterialLoads) {
      for (const item of mo.issuedItems || []) {
        if (item.coilId) {
          map.set(item.coilId, {
            moId: mo.moId,
            moNumber: mo.moNumber,
            documentId: item.documentId,
            documentNumber: item.documentNumber,
            weightKg: item.weightKg,
          });
        }
        if (item.coilPackSerial) {
          map.set(`SERIAL:${item.coilPackSerial.toLowerCase()}`, {
            moId: mo.moId,
            moNumber: mo.moNumber,
            documentId: item.documentId,
            documentNumber: item.documentNumber,
            weightKg: item.weightKg,
          });
        }
      }
    }
    return map;
  }, [moMaterialLoads]);

  const moLoadByKey = useMemo(() => {
    const map = new Map<string, MoMaterialLoadOverview>();
    for (const m of moMaterialLoads) {
      map.set(m.moId, m);
      map.set(m.moNumber, m);
    }
    return map;
  }, [moMaterialLoads]);

  const getCuttingStepsForPart = useCallback(
    (partId?: string, partCode?: string): OperationStep[] => {
      if (!partId && !partCode) return [];
      const codeNorm = String(partCode || '').trim().toLowerCase();
      const rt = effectiveRoutings.find(
        r =>
          (partId && r.partId === partId) ||
          (codeNorm && String(r.partCode || '').trim().toLowerCase() === codeNorm),
      );
      if (!rt || !Array.isArray(rt.operations)) return [];
      const explicit = rt.operations.filter(op => Boolean(op.isCuttingOperation));
      if (explicit.length > 0) return explicit;
      return rt.operations.filter(
        op =>
          String(op.processType || '').toUpperCase() === 'SHEARING' ||
          String(op.processType || '').toUpperCase() === 'BLANKING',
      );
    },
    [effectiveRoutings],
  );

  // Live active warehouse coils + any coil already allocated/loaded onto an active MO (even if remainingWeightKg = 0!)
  const activeWarehouseCoils = useMemo(() => {
    const selectedIds = new Set(rows.map(r => r.coilId).filter(Boolean));
    return coils.filter(c => {
      if (!c.coilNumber) return false;
      if (selectedIds.has(c.id)) return true;
      if (
        moAllocatedCoilMap.has(c.id) ||
        moAllocatedCoilMap.has(`SERIAL:${c.coilNumber.toLowerCase()}`)
      ) {
        return true;
      }
      const phys = String(c.physicalStatus || '').toUpperCase();
      return c.remainingWeightKg > 0.01 && phys !== 'CONSUMED' && phys !== 'DEPLETED' && phys !== 'SCRAPPED';
    });
  }, [coils, rows, moAllocatedCoilMap]);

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

  // Step 2: Coil Pack options filtered strictly to the selected Sheet on this row (+ allocated coils for linked MO)
  const getCoilOptionsForRow = useCallback(
    (row: CuttingProgramRow): { options: SearchableOption[]; matchedSheetCount: number; filteredBySheet: boolean } => {
      const sheet = resolveSheetForRow(row);
      const sourceCoils = sheet
        ? sheet.activeCoils
        : activeWarehouseCoils;

      // Ensure currently selected coil AND any coil loaded onto row's linked MO stay visible even if remainingWeightKg = 0
      const list = [...sourceCoils];
      const linkedMoLoad =
        (row.manufacturingOrderId && moLoadByKey.get(row.manufacturingOrderId)) ||
        (row.manufacturingOrderNumber && moLoadByKey.get(row.manufacturingOrderNumber)) ||
        null;
      if (linkedMoLoad) {
        for (const item of linkedMoLoad.issuedItems || []) {
          if (!item.coilId) continue;
          if (!list.some(c => c.id === item.coilId)) {
            const loadedCoil = coils.find(c => c.id === item.coilId);
            if (loadedCoil) list.unshift(loadedCoil);
          }
        }
      }
      if (row.coilId && !list.some(c => c.id === row.coilId)) {
        const current = coils.find(c => c.id === row.coilId);
        if (current) list.unshift(current);
      }

      const options: SearchableOption[] = list.map(c => {
        const alloc =
          moAllocatedCoilMap.get(c.id) ||
          moAllocatedCoilMap.get(`SERIAL:${c.coilNumber.toLowerCase()}`);
        const qualWarn =
          c.qualityStatus && c.qualityStatus !== 'AVAILABLE' ? ` · ⚠ ${c.qualityStatus}` : '';
        const whLabel = c.warehouseName ? ` · ${c.warehouseName}` : '';
        const heatLabel = c.heatNumber ? ` · ذوب ${c.heatNumber}` : '';
        const sheetTag = !sheet && c.partCode ? ` · کد ${c.partCode}` : '';
        const allocTag = alloc
          ? ` · تخصیص‌یافته به ${alloc.moNumber} (${formatNumber(Math.round(alloc.weightKg))} kg · ${alloc.documentNumber})`
          : '';
        return {
          value: c.id,
          label:
            c.remainingWeightKg <= 0.05 && alloc
              ? `${c.coilNumber} · تخصیص کامل به ${alloc.moNumber} (بدون کسر مجدد)`
              : `${c.coilNumber} · مانده ${formatNumber(Math.round(c.remainingWeightKg))} kg`,
          sublabel: `از ${formatNumber(Math.round(c.initialWeightKg || c.remainingWeightKg))} kg · ${c.materialGrade || 'ورق'} (${toPersianDigits(c.thicknessMm || 0)}×${toPersianDigits(c.widthMm || 0)})${sheetTag}${allocTag}${heatLabel}${whLabel}${qualWarn}`,
        };
      });

      return {
        options,
        matchedSheetCount: list.length,
        filteredBySheet: Boolean(sheet),
      };
    },
    [resolveSheetForRow, activeWarehouseCoils, coils, moAllocatedCoilMap, moLoadByKey],
  );

  // Build a cutting row directly from a live Manufacturing Order (with its pre-loaded coil & routing cutting step)
  const buildRowFromMoOverview = useCallback(
    (moLoad: MoMaterialLoadOverview, rowNo: number): CuttingProgramRow => {
      const part =
        parts.find(p => p.id === moLoad.partId) ||
        parts.find(p => p.code && moLoad.partCode && p.code.toLowerCase() === moLoad.partCode.toLowerCase()) ||
        null;
      const savedSpec = part ? partSpecs[part.id] : undefined;
      const bomSheet = part ? bomSheetByPartId[part.id] : undefined;
      const cutSteps = getCuttingStepsForPart(part?.id || moLoad.partId, part?.code || moLoad.partCode);
      const primaryStep = cutSteps[0] || null;

      // Prefer a coil/sheet already issued onto this MO via Material Load
      const firstIssuedCoilItem =
        moLoad.issuedItems.find(i => Boolean(i.coilId || i.coilPackSerial)) ||
        moLoad.issuedItems[0] ||
        null;
      const matchedCoil =
        (firstIssuedCoilItem?.coilId && coils.find(c => c.id === firstIssuedCoilItem.coilId)) ||
        (firstIssuedCoilItem?.coilPackSerial &&
          coils.find(
            c =>
              c.coilNumber.toLowerCase() === firstIssuedCoilItem.coilPackSerial!.toLowerCase() ||
              (c.coilCode && c.coilCode.toLowerCase() === firstIssuedCoilItem.coilPackSerial!.toLowerCase()),
          )) ||
        null;

      const candidateSheetCode =
        matchedCoil?.partCode ||
        firstIssuedCoilItem?.partCode ||
        bomSheet?.partCode ||
        savedSpec?.defaultRawMaterialCode ||
        '';
      const matchedSheet =
        (matchedCoil?.partId && sheetMaterialCatalog.find(s => s.partId === matchedCoil.partId)) ||
        (firstIssuedCoilItem?.partId && sheetMaterialCatalog.find(s => s.partId === firstIssuedCoilItem.partId)) ||
        (candidateSheetCode &&
          sheetMaterialCatalog.find(
            s => s.partCode.trim().toLowerCase() === candidateSheetCode.trim().toLowerCase(),
          )) ||
        null;

      const autoCoil =
        matchedCoil ||
        (matchedSheet && matchedSheet.activeCoils.length === 1 ? matchedSheet.activeCoils[0] : null);

      const thicknessMm =
        autoCoil?.thicknessMm ||
        firstIssuedCoilItem?.thicknessMm ||
        matchedSheet?.thicknessMm ||
        bomSheet?.thicknessMm ||
        0;
      const coilWidthMm =
        autoCoil?.widthMm ||
        firstIssuedCoilItem?.widthMm ||
        matchedSheet?.widthMm ||
        bomSheet?.widthMm ||
        1000;
      const cutDimensionMm =
        primaryStep?.cuttingDimensionMm || savedSpec?.defaultCutDimensionMm || 0;
      const sideCutMm =
        primaryStep?.cuttingSideCutMm ?? savedSpec?.defaultSideCutMm ?? null;
      const piecesPerStrip =
        primaryStep?.cuttingPiecesPerStrip ?? savedSpec?.piecesPerStrip ?? null;
      const sheetCount =
        moLoad.targetQuantity > 0 && piecesPerStrip && piecesPerStrip > 0
          ? Math.ceil(moLoad.targetQuantity / piecesPerStrip)
          : 0;
      const exactKg = calculateExactCuttingWeightKg(thicknessMm, coilWidthMm, cutDimensionMm, sheetCount);
      const cuttingRole: 'PRIMARY_MATERIAL_CUT' | 'SECONDARY_SUB_CUT' =
        primaryStep?.cuttingRole === 'SECONDARY_SUB_CUT' ? 'SECONDARY_SUB_CUT' : 'PRIMARY_MATERIAL_CUT';
      const consumesRawMaterial =
        cuttingRole === 'SECONDARY_SUB_CUT' ? false : primaryStep?.consumesRawMaterial !== false;

      const hasAlreadyIssued = Boolean(firstIssuedCoilItem?.documentNumber);

      return {
        ...createEmptyRow(rowNo),
        partId: part?.id || moLoad.partId,
        partCode: part?.code || moLoad.partCode,
        partName: part?.name || moLoad.partName,
        rawMaterialPartId: matchedCoil?.partId || matchedSheet?.partId || firstIssuedCoilItem?.partId || null,
        rawMaterialCode: matchedCoil?.partCode || matchedSheet?.partCode || candidateSheetCode || '',
        materialGrade:
          autoCoil?.materialGrade ||
          firstIssuedCoilItem?.materialGrade ||
          matchedSheet?.materialGrade ||
          bomSheet?.materialGrade ||
          '',
        thicknessMm,
        coilWidthMm,
        coilId: autoCoil?.id || firstIssuedCoilItem?.coilId || null,
        coilCode: autoCoil?.coilCode || firstIssuedCoilItem?.coilCode || null,
        coilPackSerial: autoCoil?.coilNumber || firstIssuedCoilItem?.coilPackSerial || '',
        cutDimensionMm,
        sideCutMm,
        piecesPerStrip,
        sheetCount,
        cutWeightKg: roundCuttingWeightKg(exactKg),
        estimatedPartsQty:
          piecesPerStrip && sheetCount > 0 ? Math.round(piecesPerStrip * sheetCount) : null,
        manufacturingOrderId: moLoad.moId,
        manufacturingOrderNumber: moLoad.moNumber,
        manufacturingOrderStatus: moLoad.status,
        routingStepNumber: primaryStep?.stepNumber ?? null,
        routingStepCode: primaryStep?.stepCode ?? null,
        routingStepName: primaryStep?.stepName ?? null,
        cuttingRole,
        consumesRawMaterial,
        materialAlreadyIssuedOnMo: hasAlreadyIssued,
        warehouseIssueDocId: hasAlreadyIssued ? firstIssuedCoilItem?.documentId || null : null,
        warehouseIssueDocNumber: hasAlreadyIssued ? firstIssuedCoilItem?.documentNumber || null : null,
        warehouseIssuedWeightKg: hasAlreadyIssued
          ? Number(firstIssuedCoilItem?.weightKg || roundCuttingWeightKg(exactKg) || 0)
          : null,
        warehouseIssuedAt: hasAlreadyIssued ? firstIssuedCoilItem?.postedAt || null : null,
      };
    },
    [parts, partSpecs, bomSheetByPartId, getCuttingStepsForPart, coils, sheetMaterialCatalog],
  );

  const handleAddMoToEditor = useCallback(
    (moLoad: MoMaterialLoadOverview) => {
      // If already in editor rows, notify instead of duplicating
      if (rows.some(r => r.manufacturingOrderId === moLoad.moId || r.manufacturingOrderNumber === moLoad.moNumber)) {
        setNotice({
          tone: 'info',
          title: `دستور ساخت ${moLoad.moNumber} هم‌اکنون در جدول برشکاری زیر موجود است`,
        });
        return;
      }
      setRows(prev => {
        const onlyEmptyPlaceholder =
          prev.length === 1 && !prev[0].partId && !prev[0].coilId && !prev[0].manufacturingOrderId;
        const nextRowNo = onlyEmptyPlaceholder ? 1 : prev.length + 1;
        const seeded = buildRowFromMoOverview(moLoad, nextRowNo);
        return onlyEmptyPlaceholder ? [seeded] : [...prev, seeded];
      });
      setSubView('EDITOR');
      setNotice({
        tone: 'success',
        title: `دستور ساخت ${moLoad.moNumber} (${moLoad.partName || moLoad.partCode}) به فرم برشکاری اضافه شد`,
        detail:
          moLoad.issuedItems.length > 0
            ? `رول/مواد قبلاً بارگذاری‌شده (${moLoad.issuedItems[0].coilPackSerial || moLoad.issuedItems[0].partCode} · حواله ${moLoad.issuedItems[0].documentNumber}) به‌صورت خودکار متصل شد و از کسر مجدد انبار جلوگیری می‌شود.`
            : 'اکنون رول ورق و ابعاد برش را بررسی کرده و برنامه برش را ذخیره یا چاپ نمایید.',
      });
    },
    [rows, buildRowFromMoOverview],
  );

  // Consume optional handoff prefill from Engineering Readiness, MO Management, Create MO, or Material Load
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
      if (!prefill || (!prefill.partId && !prefill.partCode && !prefill.manufacturingOrderId)) return;

      const moLoad =
        (prefill.manufacturingOrderId && moLoadByKey.get(prefill.manufacturingOrderId)) ||
        (prefill.manufacturingOrderNumber && moLoadByKey.get(prefill.manufacturingOrderNumber)) ||
        null;

      const part =
        (prefill.partId && parts.find(p => p.id === prefill.partId)) ||
        (prefill.partCode && parts.find(p => p.code === prefill.partCode)) ||
        (moLoad?.partId && parts.find(p => p.id === moLoad.partId)) ||
        null;
      const savedSpec = part ? partSpecs[part.id] : undefined;
      const cutSteps = getCuttingStepsForPart(part?.id || prefill.partId, part?.code || prefill.partCode);
      const primaryStep = cutSteps[0] || null;
      const firstIssuedItem =
        moLoad?.issuedItems.find(i => Boolean(i.coilId || i.coilPackSerial)) ||
        moLoad?.issuedItems[0] ||
        null;

      const resolvedCoil =
        (prefill.coilId && coils.find(c => c.id === prefill.coilId)) ||
        (prefill.coilPackSerial &&
          coils.find(c => c.coilNumber.toLowerCase() === prefill.coilPackSerial!.toLowerCase())) ||
        (firstIssuedItem?.coilId && coils.find(c => c.id === firstIssuedItem.coilId)) ||
        null;

      const matchedSheet =
        (resolvedCoil?.partId &&
          sheetMaterialCatalog.find(s => s.partId === resolvedCoil.partId || s.key === resolvedCoil.partId)) ||
        (prefill.rawMaterialPartId &&
          sheetMaterialCatalog.find(
            s => s.partId === prefill.rawMaterialPartId || s.key === prefill.rawMaterialPartId,
          )) ||
        (prefill.rawMaterialCode &&
          sheetMaterialCatalog.find(
            s => s.partCode.trim().toLowerCase() === prefill.rawMaterialCode!.trim().toLowerCase(),
          )) ||
        (firstIssuedItem?.partCode &&
          sheetMaterialCatalog.find(
            s => s.partCode.trim().toLowerCase() === firstIssuedItem.partCode.trim().toLowerCase(),
          )) ||
        null;

      const autoCoil =
        resolvedCoil ||
        (matchedSheet && matchedSheet.activeCoils.length === 1 ? matchedSheet.activeCoils[0] : null);
      const thicknessMm =
        autoCoil?.thicknessMm ||
        firstIssuedItem?.thicknessMm ||
        matchedSheet?.thicknessMm ||
        prefill.thicknessMm ||
        0;
      const coilWidthMm =
        autoCoil?.widthMm ||
        firstIssuedItem?.widthMm ||
        matchedSheet?.widthMm ||
        prefill.coilWidthMm ||
        1000;
      const cutDimensionMm =
        prefill.cutDimensionMm ?? primaryStep?.cuttingDimensionMm ?? savedSpec?.defaultCutDimensionMm ?? 0;
      const sideCutMm =
        prefill.sideCutMm ?? primaryStep?.cuttingSideCutMm ?? savedSpec?.defaultSideCutMm ?? null;
      const piecesPerStrip =
        prefill.piecesPerStrip ?? primaryStep?.cuttingPiecesPerStrip ?? savedSpec?.piecesPerStrip ?? null;
      const targetQty = prefill.targetQty ?? moLoad?.targetQuantity ?? null;
      const estimatedSheetCount =
        targetQty && piecesPerStrip && piecesPerStrip > 0
          ? Math.ceil(targetQty / piecesPerStrip)
          : 0;
      const exactKg = calculateExactCuttingWeightKg(
        thicknessMm,
        coilWidthMm,
        cutDimensionMm,
        estimatedSheetCount,
      );

      const resolvedCuttingRole: 'PRIMARY_MATERIAL_CUT' | 'SECONDARY_SUB_CUT' =
        prefill.cuttingRole === 'SECONDARY_SUB_CUT' || primaryStep?.cuttingRole === 'SECONDARY_SUB_CUT'
          ? 'SECONDARY_SUB_CUT'
          : 'PRIMARY_MATERIAL_CUT';
      const resolvedConsumesRaw =
        resolvedCuttingRole === 'SECONDARY_SUB_CUT'
          ? false
          : typeof prefill.consumesRawMaterial === 'boolean'
            ? prefill.consumesRawMaterial
            : primaryStep?.consumesRawMaterial !== false;

      const docNum = prefill.warehouseIssueDocNumber || firstIssuedItem?.documentNumber || null;
      const alreadyLoaded = Boolean(prefill.materialAlreadyIssuedOnMo || docNum);

      const seededRow: CuttingProgramRow = {
        ...createEmptyRow(1),
        partId: part?.id || prefill.partId || moLoad?.partId || '',
        partCode: part?.code || prefill.partCode || moLoad?.partCode || '',
        partName: part?.name || prefill.partName || moLoad?.partName || '',
        rawMaterialPartId: resolvedCoil?.partId || matchedSheet?.partId || prefill.rawMaterialPartId || null,
        rawMaterialCode:
          resolvedCoil?.partCode ||
          matchedSheet?.partCode ||
          prefill.rawMaterialCode ||
          firstIssuedItem?.partCode ||
          savedSpec?.defaultRawMaterialCode ||
          '',
        materialGrade:
          autoCoil?.materialGrade ||
          firstIssuedItem?.materialGrade ||
          matchedSheet?.materialGrade ||
          prefill.materialGrade ||
          '',
        thicknessMm,
        coilWidthMm,
        coilId: autoCoil?.id || prefill.coilId || firstIssuedItem?.coilId || null,
        coilCode: autoCoil?.coilCode || prefill.coilCode || firstIssuedItem?.coilCode || null,
        coilPackSerial:
          autoCoil?.coilNumber || prefill.coilPackSerial || firstIssuedItem?.coilPackSerial || '',
        cutDimensionMm,
        sideCutMm,
        piecesPerStrip,
        sheetCount: estimatedSheetCount,
        cutWeightKg: roundCuttingWeightKg(exactKg),
        estimatedPartsQty:
          piecesPerStrip && estimatedSheetCount > 0 ? Math.round(piecesPerStrip * estimatedSheetCount) : null,
        manufacturingOrderId: prefill.manufacturingOrderId || moLoad?.moId || null,
        manufacturingOrderNumber: prefill.manufacturingOrderNumber || moLoad?.moNumber || null,
        manufacturingOrderStatus: prefill.manufacturingOrderStatus || moLoad?.status || null,
        routingStepNumber: prefill.routingStepNumber ?? primaryStep?.stepNumber ?? null,
        routingStepCode: prefill.routingStepCode ?? primaryStep?.stepCode ?? null,
        routingStepName: prefill.routingStepName ?? primaryStep?.stepName ?? null,
        cuttingRole: resolvedCuttingRole,
        consumesRawMaterial: resolvedConsumesRaw,
        materialAlreadyIssuedOnMo: alreadyLoaded,
        warehouseIssueDocId: prefill.warehouseIssueDocId || firstIssuedItem?.documentId || null,
        warehouseIssueDocNumber: docNum,
        warehouseIssuedWeightKg:
          prefill.warehouseIssuedWeightKg ?? firstIssuedItem?.weightKg ?? null,
      };

      setEditingId(null);
      setSubView('EDITOR');
      setRows([seededRow]);
      const sourceText = prefill.sourceLabel || (seededRow.manufacturingOrderNumber ? `دستور ساخت ${seededRow.manufacturingOrderNumber}` : 'صفحه آمادگی تولید');
      setNotice({
        tone: 'info',
        title: `قطعه «${seededRow.partName || seededRow.partCode}» از ${sourceText} بارگذاری شد`,
        detail: alreadyLoaded
          ? `حواله بارگذاری مواد (${docNum || 'تخصیص MO'}) و رول (${seededRow.coilPackSerial || seededRow.rawMaterialCode}) به‌صورت خودکار متصل شدند و از کسر مجدد موجودی انبار جلوگیری می‌شود.`
          : matchedSheet
            ? `ورق ماده اولیه BOM (${matchedSheet.partCode} — ${matchedSheet.partName}) با ${toPersianDigits(matchedSheet.activeCoils.length)} کویل‌پک آماده انتخاب است.`
            : 'اکنون جنس ورق و کویل‌پک مورد نظر را انتخاب و تعداد برگ برش را وارد کنید.',
      });
    } catch {
      // Ignore malformed prefill payload
    }
  }, [loading, parts, partSpecs, sheetMaterialCatalog, moLoadByKey, coils, getCuttingStepsForPart]);

  // Live exact total weight calculation + per-coil remaining balance preview
  const liveWeightSummary = useMemo(() => {
    let exactSum = 0;
    const unissuedWeightByCoil = new Map<string, number>();
    const issuedWeightByCoil = new Map<string, number>();

    for (const r of rows) {
      const isSecondarySubCut =
        r.consumesRawMaterial === false || r.cuttingRole === 'SECONDARY_SUB_CUT';
      const exactRow = calculateExactCuttingWeightKg(
        r.thicknessMm,
        r.coilWidthMm,
        r.cutDimensionMm,
        r.sheetCount,
      );
      if (!isSecondarySubCut) {
        exactSum += exactRow;
      }
      if (r.coilId && !isSecondarySubCut) {
        if (r.warehouseIssueDocNumber || r.materialAlreadyIssuedOnMo) {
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
        materialAlreadyIssuedOnMo: false,
      }));
      return;
    }
    const coil = coils.find(c => c.id === coilId);
    if (!coil) return;

    const alloc =
      moAllocatedCoilMap.get(coil.id) ||
      moAllocatedCoilMap.get(`SERIAL:${coil.coilNumber.toLowerCase()}`);

    updateRowField(rowId, prev => {
      const allocMatchesMo =
        Boolean(alloc) &&
        (!prev.manufacturingOrderId ||
          prev.manufacturingOrderId === alloc!.moId ||
          prev.manufacturingOrderNumber === alloc!.moNumber);
      const shouldLinkAlloc = Boolean(alloc) && allocMatchesMo && coil.remainingWeightKg <= 0.05;
      return {
        ...prev,
        coilId: coil.id,
        coilCode: coil.coilCode || null,
        coilPackSerial: coil.coilNumber,
        thicknessMm: coil.thicknessMm || prev.thicknessMm,
        coilWidthMm: coil.widthMm || prev.coilWidthMm || 1000,
        materialGrade: coil.materialGrade || prev.materialGrade,
        rawMaterialCode: coil.partCode || prev.rawMaterialCode,
        rawMaterialPartId: coil.partId || prev.rawMaterialPartId,
        ...(shouldLinkAlloc && alloc
          ? {
              manufacturingOrderId: prev.manufacturingOrderId || alloc.moId,
              manufacturingOrderNumber: prev.manufacturingOrderNumber || alloc.moNumber,
              materialAlreadyIssuedOnMo: true,
              warehouseIssueDocId: prev.warehouseIssueDocId || alloc.documentId,
              warehouseIssueDocNumber: prev.warehouseIssueDocNumber || alloc.documentNumber,
              warehouseIssuedWeightKg: prev.warehouseIssuedWeightKg || alloc.weightKg,
            }
          : {}),
      };
    });
  };

  const handleSelectPart = (rowId: string, partId: string) => {
    const part = parts.find(p => p.id === partId);
    if (!part) return;
    const savedSpec = partSpecs[part.id];
    const bomSheet = bomSheetByPartId[part.id];
    const cutSteps = getCuttingStepsForPart(part.id, part.code);
    const primaryStep = cutSteps[0] || null;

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
      const nextRole: 'PRIMARY_MATERIAL_CUT' | 'SECONDARY_SUB_CUT' =
        primaryStep?.cuttingRole === 'SECONDARY_SUB_CUT'
          ? 'SECONDARY_SUB_CUT'
          : prev.cuttingRole || 'PRIMARY_MATERIAL_CUT';

      return {
        ...prev,
        partId: part.id,
        partCode: part.code,
        partName: part.name,
        partAlias: part.shopFloorAlias || getPartShopFloorAlias({ partId: part.id, partCode: part.code }) || undefined,
        cutDimensionMm: primaryStep?.cuttingDimensionMm ?? savedSpec?.defaultCutDimensionMm ?? prev.cutDimensionMm,
        sideCutMm: primaryStep?.cuttingSideCutMm ?? savedSpec?.defaultSideCutMm ?? prev.sideCutMm,
        piecesPerStrip: primaryStep?.cuttingPiecesPerStrip ?? savedSpec?.piecesPerStrip ?? prev.piecesPerStrip,
        routingStepNumber: primaryStep?.stepNumber ?? null,
        routingStepCode: primaryStep?.stepCode ?? null,
        routingStepName: primaryStep?.stepName ?? null,
        cuttingRole: nextRole,
        consumesRawMaterial: nextRole === 'SECONDARY_SUB_CUT' ? false : true,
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
    const localMax = programs.reduce((acc, p) => {
      const n = Number(String(p.cuttingNumber || '').replace(/[^\d]/g, ''));
      return Number.isFinite(n) && n > acc ? n : acc;
    }, 405191);
    const serverNext = Number(String(suggestedNextCuttingNumber || '').replace(/[^\d]/g, ''));
    const nextNum = Math.max(localMax + 1, Number.isFinite(serverNext) && serverNext > 0 ? serverNext : 405192);
    setCuttingNumber(String(nextNum));
    setSuggestedNextCuttingNumber(String(nextNum));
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
      const label = resolvePartDisplayName(
        { partId: r.partId, partCode: r.partCode, partName: r.partName, partAlias: r.partAlias },
        partDisplayMode,
      );
      if (r.piecesPerStrip && r.piecesPerStrip > 0 && r.sheetCount > 0) {
        const totalPcs = Math.round(r.piecesPerStrip * r.sheetCount);
        lines.push(
          `هر باند ${label} ${toPersianDigits(r.piecesPerStrip)} قطعه — جمعاً ${formatNumber(totalPcs)} قطعه (${formatNumber(r.sheetCount)} برگ)`,
        );
      } else if (r.sheetCount > 0) {
        lines.push(
          `${label}: ${formatNumber(r.sheetCount)} برگ برش (${formatNumber(Math.round(r.cutWeightKg))} کیلوگرم)`,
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
      if (json.nextCuttingNumber) {
        setSuggestedNextCuttingNumber(String(json.nextCuttingNumber));
      }
      if (json.lastCuttingNumber || json.sequenceMeta) {
        setLastCuttingSequenceMeta({
          lastCuttingNumber: json.lastCuttingNumber
            ? String(json.lastCuttingNumber)
            : json.sequenceMeta?.lastCuttingNumber
              ? String(json.sequenceMeta.lastCuttingNumber)
              : savedDoc.cuttingNumber,
          lastMoNumber: json.sequenceMeta?.lastMoNumber || undefined,
        });
      }
      setPrograms(prev => {
        const exists = prev.some(p => p.id === savedDoc.id);
        return exists ? prev.map(p => (p.id === savedDoc.id ? savedDoc : p)) : [savedDoc, ...prev];
      });
      setNotice({
        tone: 'success',
        title: json.message || `برنامه برشکاری شماره ${savedDoc.cuttingNumber} ثبت شد`,
        detail: `ذخیره شد و شماره ترتیب برشکاری ثبت گردید${json.nextCuttingNumber ? ` · شماره پیشنهادی فرم بعدی: ${toPersianDigits(String(json.nextCuttingNumber))}` : ''}. اکنون می‌توانید فرم را چاپ کنید یا برای ردیف‌ها دستور تولید (MO) صادر نمایید.`,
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
            `${r.partName} ${r.partCode} ${r.partAlias || getPartShopFloorAlias({ partId: r.partId, partCode: r.partCode })} ${r.coilPackSerial} ${r.materialGrade} ${r.rawMaterialCode} ${r.manufacturingOrderNumber || ''}`,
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
            onClick={() => setIsSlittingOptimizerOpen(true)}
            className="sap-btn-emphasized px-2.5 py-1.5 text-xs inline-flex items-center gap-1 cursor-pointer"
            title="محاسبه الگوهای بهینه نواربری یک‌بعدی کلاف (1D Slitting) با لحاظ پرت تیغه و حاشیه لبه"
          >
            <Sparkles className="w-3.5 h-3.5" />
            <span>بهینه‌ساز نواربری کلاف</span>
          </button>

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

          <PartDisplayModeToggle compact size="xs" />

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
                <div className="flex items-center justify-between gap-1 mb-1">
                  <label className="text-[11px] font-semibold text-[var(--fiori-text-secondary)]">
                    شماره برش
                  </label>
                  {suggestedNextCuttingNumber && cuttingNumber !== suggestedNextCuttingNumber && (
                    <button
                      type="button"
                      onClick={() => setCuttingNumber(suggestedNextCuttingNumber)}
                      className="text-[10px] font-semibold text-[var(--fiori-brand)] hover:underline cursor-pointer"
                      title="اعمال خودکار شماره ترتیب بعدی برشکاری پیوسته با دستورات تولید"
                    >
                      پیشنهادی: {toPersianDigits(suggestedNextCuttingNumber)}
                    </button>
                  )}
                </div>
                <input
                  type="text"
                  dir="ltr"
                  value={cuttingNumber}
                  onChange={e => setCuttingNumber(e.target.value)}
                  placeholder={suggestedNextCuttingNumber || '405192'}
                  className="fiori-input w-full font-mono font-bold text-center"
                />
                <div className="mt-1 text-[10px] text-[var(--fiori-text-muted)] flex items-center justify-between gap-1">
                  <span>
                    بعدی: <strong className="font-mono text-[var(--fiori-brand)]">{toPersianDigits(suggestedNextCuttingNumber)}</strong>
                  </span>
                  {lastCuttingSequenceMeta?.lastMoNumber && (
                    <span className="truncate font-mono" title={`آخرین دستور ساخت متصل: ${lastCuttingSequenceMeta.lastMoNumber}`}>
                      پیوستگی: {lastCuttingSequenceMeta.lastMoNumber}
                    </span>
                  )}
                </div>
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

          {/* Active Manufacturing Orders (MO) ↔ Cutting Program Direct Bridge */}
          {moMaterialLoads.length > 0 && (
            <div className="fiori-horizon-card bg-[var(--fiori-bg-surface)] border border-[var(--fiori-border-default)] rounded-[var(--fiori-radius-md)] px-3.5 py-2.5 space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2 text-xs">
                  <Scissors className="w-4 h-4 text-[var(--fiori-brand)] shrink-0" />
                  <span className="font-bold text-[var(--fiori-text-primary)]">
                    دستورات ساخت فعال (MO) آماده اتصال به برشکاری:
                  </span>
                  <span className="text-[var(--fiori-text-secondary)] tabular-nums">
                    <strong className="font-mono text-[var(--fiori-brand)]">
                      {formatNumber(moMaterialLoads.length)}
                    </strong>{' '}
                    دستور ساخت
                  </span>
                </div>
                <span className="text-[11px] text-[var(--fiori-text-muted)]">
                  با کلیک روی هر MO، قطعه، گام برشکاری مسیر تولید و رول بارگذاری‌شده (حتی در صورت مصرف کامل رول) بدون کسر مجدد انبار وارد فرم می‌شود.
                </span>
              </div>
              <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-2 pt-1.5 border-t border-[var(--fiori-border-subtle)]">
                {moMaterialLoads.slice(0, 9).map(mo => {
                  const linkedProgram = programs.find(p =>
                    p.rows.some(
                      r => r.manufacturingOrderId === mo.moId || r.manufacturingOrderNumber === mo.moNumber,
                    ),
                  );
                  const alreadyInEditor = rows.some(
                    r => r.manufacturingOrderId === mo.moId || r.manufacturingOrderNumber === mo.moNumber,
                  );
                  const firstIssued = mo.issuedItems[0];
                  return (
                    <div
                      key={mo.moId}
                      className={`rounded-[var(--fiori-radius-sm)] border p-2 text-[11px] flex flex-col justify-between gap-1.5 transition-colors ${
                        alreadyInEditor
                          ? 'bg-[#ebf5ff] border-[#9ecbff]'
                          : 'bg-[var(--fiori-bg-subtle)] border-[var(--fiori-border-subtle)]'
                      }`}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <div className="font-mono font-bold text-[var(--fiori-brand)] truncate" dir="ltr">
                            {mo.moNumber}
                          </div>
                          <div className="font-semibold text-[var(--fiori-text-primary)] truncate">
                            {resolvePartDisplayName(
                              { partId: mo.partId, partCode: mo.partCode, partName: mo.partName || mo.partCode },
                              partDisplayMode,
                            )}
                          </div>
                        </div>
                        <span className="shrink-0 font-mono text-[10px] px-1.5 py-0.5 rounded bg-white border border-[var(--fiori-border-subtle)] text-[var(--fiori-text-secondary)] tabular-nums">
                          {formatNumber(mo.targetQuantity)} عدد
                        </span>
                      </div>
                      <div className="flex flex-wrap items-center gap-1.5 text-[10px]">
                        {mo.issuedItems.length > 0 ? (
                          <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-[#eef8f2] border border-[#b5e0c6] text-[#107e3e] font-semibold">
                            <CheckCircle2 className="w-3 h-3 shrink-0" />
                            <span>
                              مواد بارگذاری‌شده: {formatNumber(Math.round(mo.totalIssuedWeightKg))} kg
                              {firstIssued?.coilPackSerial ? ` · رول ${firstIssued.coilPackSerial}` : ''}
                            </span>
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-white border border-[var(--fiori-border-subtle)] text-[var(--fiori-text-muted)]">
                            بدون بارگذاری قبلی (کسر با حواله ۲۶۱)
                          </span>
                        )}
                      </div>
                      <div className="flex items-center gap-1.5 pt-1 border-t border-[var(--fiori-border-subtle)]/70">
                        <button
                          type="button"
                          onClick={() => handleAddMoToEditor(mo)}
                          className={`flex-1 px-2 py-1 rounded text-[10px] font-bold inline-flex items-center justify-center gap-1 cursor-pointer transition-colors ${
                            alreadyInEditor
                              ? 'bg-[var(--fiori-brand)] text-white'
                              : 'bg-white border border-[var(--fiori-brand-border)] text-[var(--fiori-brand)] hover:bg-[#ebf5ff]'
                          }`}
                        >
                          <Plus className="w-3 h-3" />
                          <span>{alreadyInEditor ? 'در جدول فرم فعال است' : 'افزودن به فرم برشکاری'}</span>
                        </button>
                        {linkedProgram && (
                          <button
                            type="button"
                            onClick={() => handleLoadProgramToEditor(linkedProgram)}
                            className="px-2 py-1 rounded border border-[var(--fiori-positive-border)] bg-[var(--fiori-positive-bg)] text-[var(--fiori-positive)] text-[10px] font-mono font-bold hover:bg-[#ddf3e4] cursor-pointer"
                            title="باز کردن برنامه برشکاری ثبت‌شده برای این دستور ساخت"
                          >
                            فرم #{linkedProgram.cuttingNumber}
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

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

                          {/* Routing Cutting Operation & Material Consumption Role (Primary vs Secondary Sub-Cut) */}
                          {(() => {
                            const partCutSteps = getCuttingStepsForPart(row.partId, row.partCode);
                            const isSubCut =
                              row.consumesRawMaterial === false || row.cuttingRole === 'SECONDARY_SUB_CUT';
                            return (
                              <div className="pt-1 border-t border-[var(--fiori-border-subtle)] space-y-1">
                                {partCutSteps.length > 0 && (
                                  <select
                                    value={row.routingStepNumber != null ? String(row.routingStepNumber) : ''}
                                    onChange={e => {
                                      const stepNum = Number(e.target.value);
                                      const chosen = partCutSteps.find(s => s.stepNumber === stepNum);
                                      if (!chosen) {
                                        updateRowField(row.id, prev => ({
                                          ...prev,
                                          routingStepNumber: null,
                                          routingStepCode: null,
                                          routingStepName: null,
                                        }));
                                        return;
                                      }
                                      const role: 'PRIMARY_MATERIAL_CUT' | 'SECONDARY_SUB_CUT' =
                                        chosen.cuttingRole === 'SECONDARY_SUB_CUT'
                                          ? 'SECONDARY_SUB_CUT'
                                          : 'PRIMARY_MATERIAL_CUT';
                                      updateRowField(row.id, prev => ({
                                        ...prev,
                                        routingStepNumber: chosen.stepNumber,
                                        routingStepCode: chosen.stepCode,
                                        routingStepName: chosen.stepName,
                                        cuttingRole: role,
                                        consumesRawMaterial: role === 'SECONDARY_SUB_CUT' ? false : chosen.consumesRawMaterial !== false,
                                        cutDimensionMm: chosen.cuttingDimensionMm || prev.cutDimensionMm,
                                        sideCutMm: chosen.cuttingSideCutMm ?? prev.sideCutMm,
                                        piecesPerStrip: chosen.cuttingPiecesPerStrip ?? prev.piecesPerStrip,
                                      }));
                                    }}
                                    className="fiori-input w-full text-[10px] py-0.5 cursor-pointer"
                                    title="انتخاب گام برشکاری از مسیر تولید (Routing)"
                                  >
                                    <option value="">گام برش مسیر تولید...</option>
                                    {partCutSteps.map(st => (
                                      <option key={st.stepNumber} value={String(st.stepNumber)}>
                                        {st.stepCode} — {st.stepName} (
                                        {st.cuttingRole === 'SECONDARY_SUB_CUT' || st.consumesRawMaterial === false
                                          ? 'تقسیم سایز · بدون کسر'
                                          : 'مصرف مواد'}
                                        )
                                      </option>
                                    ))}
                                  </select>
                                )}
                                <button
                                  type="button"
                                  onClick={() =>
                                    updateRowField(row.id, prev => {
                                      const nextSubCut = !(
                                        prev.consumesRawMaterial === false ||
                                        prev.cuttingRole === 'SECONDARY_SUB_CUT'
                                      );
                                      return {
                                        ...prev,
                                        cuttingRole: nextSubCut ? 'SECONDARY_SUB_CUT' : 'PRIMARY_MATERIAL_CUT',
                                        consumesRawMaterial: !nextSubCut,
                                      };
                                    })
                                  }
                                  className={`w-full px-1.5 py-0.5 rounded border text-[10px] font-semibold inline-flex items-center justify-center gap-1 cursor-pointer transition-colors ${
                                    isSubCut
                                      ? 'bg-[#ebf5ff] border-[#9ecbff] text-[#0a6ed1]'
                                      : 'bg-[#fffbf2] border-[#f5d38c] text-[#92400e]'
                                  }`}
                                  title="کلیک برای تغییر بین برش اولیه (مصرف مواد از انبار) و برش ثانویه (تقسیم به سایز کوچکتر بدون کسر مجدد از انبار)"
                                >
                                  <Scissors className="w-3 h-3 shrink-0" />
                                  <span>
                                    {isSubCut
                                      ? 'برش ثانویه (تقسیم سایز · بدون کسر انبار)'
                                      : 'برش اولیه (مصرف مواد / رول انبار)'}
                                  </span>
                                </button>
                              </div>
                            );
                          })()}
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
                              {(matchingMos.length > 0 || openMos.length > 0) && (
                                <select
                                  value=""
                                  onChange={e => {
                                    const chosenId = e.target.value;
                                    const moOverview = moLoadByKey.get(chosenId);
                                    if (moOverview) {
                                      const seeded = buildRowFromMoOverview(moOverview, row.rowNo);
                                      updateRowField(row.id, prev => ({
                                        ...prev,
                                        partId: prev.partId || seeded.partId,
                                        partCode: prev.partCode || seeded.partCode,
                                        partName: prev.partName || seeded.partName,
                                        manufacturingOrderId: moOverview.moId,
                                        manufacturingOrderNumber: moOverview.moNumber,
                                        manufacturingOrderStatus: moOverview.status,
                                        coilId: prev.coilId || seeded.coilId,
                                        coilCode: prev.coilCode || seeded.coilCode,
                                        coilPackSerial: prev.coilPackSerial || seeded.coilPackSerial,
                                        rawMaterialPartId: prev.rawMaterialPartId || seeded.rawMaterialPartId,
                                        rawMaterialCode: prev.rawMaterialCode || seeded.rawMaterialCode,
                                        materialGrade: prev.materialGrade || seeded.materialGrade,
                                        thicknessMm: prev.thicknessMm || seeded.thicknessMm,
                                        coilWidthMm: prev.coilWidthMm || seeded.coilWidthMm,
                                        cutDimensionMm: prev.cutDimensionMm || seeded.cutDimensionMm,
                                        sideCutMm: prev.sideCutMm ?? seeded.sideCutMm,
                                        piecesPerStrip: prev.piecesPerStrip ?? seeded.piecesPerStrip,
                                        sheetCount: prev.sheetCount || seeded.sheetCount,
                                        routingStepNumber: prev.routingStepNumber ?? seeded.routingStepNumber,
                                        routingStepCode: prev.routingStepCode ?? seeded.routingStepCode,
                                        routingStepName: prev.routingStepName ?? seeded.routingStepName,
                                        materialAlreadyIssuedOnMo:
                                          prev.materialAlreadyIssuedOnMo || seeded.materialAlreadyIssuedOnMo,
                                        warehouseIssueDocId: prev.warehouseIssueDocId || seeded.warehouseIssueDocId,
                                        warehouseIssueDocNumber:
                                          prev.warehouseIssueDocNumber || seeded.warehouseIssueDocNumber,
                                        warehouseIssuedWeightKg:
                                          prev.warehouseIssuedWeightKg ?? seeded.warehouseIssuedWeightKg,
                                      }));
                                      return;
                                    }
                                    const chosen = openMos.find(m => m.id === chosenId);
                                    if (!chosen) return;
                                    updateRowField(row.id, prev => ({
                                      ...prev,
                                      partId: prev.partId || chosen.partId,
                                      partCode: prev.partCode || chosen.partCode,
                                      partName: prev.partName || chosen.partName,
                                      manufacturingOrderId: chosen.id,
                                      manufacturingOrderNumber: chosen.moNumber,
                                      manufacturingOrderStatus: chosen.status,
                                    }));
                                  }}
                                  className="fiori-input w-full text-[10px] py-1 cursor-pointer"
                                >
                                  <option value="">اتصال به MO موجود...</option>
                                  {(matchingMos.length > 0 ? matchingMos : openMos).map(m => {
                                    const load = moLoadByKey.get(m.id);
                                    return (
                                      <option key={m.id} value={m.id}>
                                        {m.moNumber} · {m.partName || m.partCode} ({formatNumber(m.targetQuantity)})
                                        {load && load.issuedItems.length > 0 ? ' ✓ بارگذاری‌شده' : ''}
                                      </option>
                                    );
                                  })}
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

                          {/* Warehouse Goods Issue (MIGO 261) / Sub-Cut / Pre-Loaded MO Linkage */}
                          <div className="pt-1 border-t border-[var(--fiori-border-subtle)]">
                            {row.consumesRawMaterial === false || row.cuttingRole === 'SECONDARY_SUB_CUT' ? (
                              <div className="w-full px-1.5 py-1 rounded bg-[#ebf5ff] border border-[#9ecbff] text-[#0a6ed1] text-[10px] font-semibold text-center">
                                برش ثانویه · بدون کسر انبار
                              </div>
                            ) : row.warehouseIssueDocNumber ? (
                              <button
                                type="button"
                                onClick={() => router.traceDocument(row.warehouseIssueDocNumber!)}
                                className="w-full px-1.5 py-1 rounded bg-[var(--fiori-positive-bg)] border border-[var(--fiori-positive-border)] text-[var(--fiori-positive)] text-[10px] font-mono font-semibold inline-flex items-center justify-center gap-1 hover:bg-[#ddf3e4] cursor-pointer"
                                title={
                                  row.materialAlreadyIssuedOnMo
                                    ? 'متصل به حواله بارگذاری مواد دستور ساخت (بدون کسر مجدد از انبار)'
                                    : 'مشاهده سند حواله خروج ۲۶۱ در کاردکس انبار'
                                }
                              >
                                <CheckCircle2 className="w-3 h-3 shrink-0" />
                                <span className="truncate">{row.warehouseIssueDocNumber}</span>
                              </button>
                            ) : (
                              <button
                                type="button"
                                disabled={
                                  (!row.coilId && !row.materialAlreadyIssuedOnMo) ||
                                  row.cutWeightKg <= 0 ||
                                  issuingWarehouse ||
                                  saving
                                }
                                onClick={() => handleIssueToWarehouse([row.id])}
                                className="w-full px-1.5 py-1 rounded border border-[var(--fiori-brand-border)] bg-[var(--fiori-brand-bg)] text-[var(--fiori-brand)] hover:bg-[#dceeff] disabled:opacity-40 text-[10px] font-semibold inline-flex items-center justify-center gap-1 cursor-pointer transition-colors"
                                title={
                                  row.materialAlreadyIssuedOnMo
                                    ? 'اتصال این ردیف به حواله ۲۶۱ قبلی دستور ساخت (بدون کسر مجدد از انبار)'
                                    : !row.coilId
                                      ? 'ابتدا یک رول فعال از انبار انتخاب کنید'
                                      : 'ثبت حواله خروج ۲۶۱ و کسر دقیق وزن این ردیف از مانده رول'
                                }
                              >
                                <PackageCheck className="w-3 h-3 shrink-0" />
                                <span>{row.materialAlreadyIssuedOnMo ? 'اتصال به حواله MO' : 'حواله ۲۶۱ انبار'}</span>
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
                                  {resolvePartDisplayName(
                                    { partId: r.partId, partCode: r.partCode, partName: r.partName, partAlias: r.partAlias },
                                    partDisplayMode,
                                  )}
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

      <CoilSlittingOptimizerModal
        isOpen={isSlittingOptimizerOpen}
        onClose={() => setIsSlittingOptimizerOpen(false)}
        coils={coils}
        actorName={getActiveFactoryUser()?.displayName || 'مهندس برنامه‌ریزی'}
        onProgramCreated={() => {
          loadAllData();
          if (onRefreshData) onRefreshData();
        }}
      />
    </div>
  );
};
