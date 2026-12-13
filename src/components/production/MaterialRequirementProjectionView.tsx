import React, { useState, useMemo, useEffect, useCallback } from 'react';
import {
  Boxes,
  AlertTriangle,
  CheckCircle2,
  Clock,
  ShoppingCart,
  Download,
  Printer,
  Search,
  SlidersHorizontal,
  ChevronDown,
  ChevronRight,
  Layers,
  RefreshCw,
  Info,
  ExternalLink,
} from 'lucide-react';
import { MultiPartScheduleItem, WORK_DAYS } from './ErpProductionWorkbenchView';
import { formatNumber, toPersianDigits, exportToCsv } from '../../utils/formatters';
import { roundQuantityByUom } from '../../utils/uomConversion';
import { formatToJalali } from '../../utils/jalali';
import { getActiveFactoryUser } from '../../utils/userDirectoryStorage';
import { useErpRouter } from '../../context/RouterContext';
import {
  FioriDialog,
  FioriDynamicPage,
  FioriMessageStrip,
  FioriObjectStatus,
  FioriToolbar,
} from '../fiori/ui';
import { EmptyState } from '../common/EmptyState';
import { ClearFiltersButton } from '../common/ClearFiltersButton';
import { ManufacturingOrder } from '../../types/productionWip';
import { Part, PhysicalCoil, StageInventorySummary } from '../../types/inventory';

interface MaterialRequirementProjectionViewProps {
  scheduleItems: MultiPartScheduleItem[];
  onOpenOrderTimeline?: (order: MultiPartScheduleItem) => void;
}

interface DemandLine {
  moId: string;
  moNumber: string;
  partCode: string;
  partName: string;
  remainingMoQty: number;
  targetMoQty: number;
  qtyPerParent: number;
  scrapFactorPct: number;
  grossRequiredQty: number;
  sourceType: 'BOM' | 'PART_SPEC';
  bomCode?: string;
  startDateIso: string;
  endDateIso: string;
  scheduleItemRef?: MultiPartScheduleItem;
}

interface OpenPrInfo {
  prNumber: string;
  status: string;
  requestedQty: number;
  requiredDate: string;
}

interface RealMaterialProjection {
  materialKey: string;
  code: string;
  name: string;
  grade: string;
  thicknessMm: number;
  widthMm: number;
  unitCode: string; // 'KG' | 'PCS' | ...
  unitLabel: string; // 'کیلوگرم' | 'عدد' | ...
  partId?: string;
  isCatalogPart: boolean;
  onHandQty: number;
  physicalCoilCount: number;
  openPrQty: number;
  openPrs: OpenPrInfo[];
  safetyStockQty: number;
  baseRequiredQty: number;
  simulatedRequiredQty: number;
  projectedBalanceQty: number;
  netShortageQty: number;
  recommendedPrQty: number;
  riskCategory: 'CRITICAL' | 'WARNING' | 'HEALTHY';
  demandLines: DemandLine[];
  dailyTimelineBalances: Array<{
    dayIndex: number;
    dayLabel: string;
    dailyDemand: number;
    endingBalance: number;
    isDeficit: boolean;
    isBelowSafety: boolean;
  }>;
  stockoutDayIndex: number | null;
}

function normalizeUnit(u?: string | null): { code: string; label: string } {
  const raw = String(u || '').trim().toUpperCase();
  if (raw === 'KG' || raw === 'کیلوگرم' || raw === 'KILOGRAM') {
    return { code: 'KG', label: 'کیلوگرم' };
  }
  if (raw === 'M' || raw === 'METER' || raw === 'متر') {
    return { code: 'M', label: 'متر' };
  }
  if (raw === 'L' || raw === 'LITER' || raw === 'لیتر') {
    return { code: 'L', label: 'لیتر' };
  }
  if (raw === 'SET' || raw === 'دست' || raw === 'ست') {
    return { code: 'SET', label: 'ست' };
  }
  return { code: 'PCS', label: 'عدد' };
}

function getWorkDayIndexFromIso(iso?: string | null): number {
  if (!iso) return 1;
  const d = new Date(`${String(iso).slice(0, 10)}T12:00:00`);
  if (Number.isNaN(d.getTime())) return 1;
  const jsDay = d.getDay(); // Sat=6 -> 1, Sun=0 -> 2, Mon=1 -> 3, Tue=2 -> 4, Wed=3 -> 5, Thu=4 -> 6, Fri=5 -> 1
  if (jsDay === 6) return 1;
  if (jsDay === 0) return 2;
  if (jsDay === 1) return 3;
  if (jsDay === 2) return 4;
  if (jsDay === 3) return 5;
  if (jsDay === 4) return 6;
  return 1;
}

export const MaterialRequirementProjectionView: React.FC<MaterialRequirementProjectionViewProps> = ({
  scheduleItems,
  onOpenOrderTimeline,
}) => {
  const { traceDocument, navigate } = useErpRouter();

  // Live Real ERP Data from PostgreSQL APIs
  const [liveOrders, setLiveOrders] = useState<ManufacturingOrder[]>([]);
  const [liveBoms, setLiveBoms] = useState<any[]>([]);
  const [liveParts, setLiveParts] = useState<Part[]>([]);
  const [liveInventory, setLiveInventory] = useState<StageInventorySummary[]>([]);
  const [liveCoils, setLiveCoils] = useState<PhysicalCoil[]>([]);
  const [livePrs, setLivePrs] = useState<any[]>([]);
  const [loading, setLoading] = useState<boolean>(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [lastSyncedAt, setLastSyncedAt] = useState<string>('');

  // What-If Simulation Parameters (applied strictly to real demand)
  const [demandSurgePercent, setDemandSurgePercent] = useState<number>(0);
  const [scrapSurgePercent, setScrapSurgePercent] = useState<number>(0);
  const [isSimulationOpen, setIsSimulationOpen] = useState<boolean>(false);

  // Filters & Search
  const [searchTerm, setSearchTerm] = useState<string>('');
  const [selectedRiskFilter, setSelectedRiskFilter] = useState<'ALL' | 'CRITICAL' | 'WARNING' | 'HEALTHY'>('ALL');
  const [selectedUnitFilter, setSelectedUnitFilter] = useState<'ALL' | 'KG' | 'PCS'>('ALL');

  // Row expand state
  const [expandedMaterialKey, setExpandedMaterialKey] = useState<string | null>(null);

  // Real PR Issuance Modal
  const [selectedForPr, setSelectedForPr] = useState<RealMaterialProjection | null>(null);
  const [prCustomQty, setPrCustomQty] = useState<string>('');
  const [prNote, setPrNote] = useState<string>('');
  const [isSubmittingPr, setIsSubmittingPr] = useState<boolean>(false);
  const [prFeedback, setPrFeedback] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  const loadLiveProjectionData = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const [moRes, bomRes, partsRes, invRes, coilsRes, prRes] = await Promise.all([
        fetch('/api/wip/manufacturing-orders').then(r => r.json()).catch(() => ({ success: false, data: [] })),
        fetch('/api/production/boms').then(r => r.json()).catch(() => ({ success: false, data: [] })),
        fetch('/api/parts').then(r => r.json()).catch(() => ({ success: false, data: [] })),
        fetch('/api/inventory/summary').then(r => r.json()).catch(() => ({ success: false, data: [] })),
        fetch('/api/inventory/coils').then(r => r.json()).catch(() => ({ success: false, data: [] })),
        fetch('/api/mrp/purchase-requisitions').then(r => r.json()).catch(() => ({ success: false, data: [] })),
      ]);

      setLiveOrders(Array.isArray(moRes?.data) ? moRes.data : []);
      setLiveBoms(Array.isArray(bomRes?.data) ? bomRes.data : []);
      setLiveParts(Array.isArray(partsRes?.data) ? partsRes.data : []);
      setLiveInventory(Array.isArray(invRes?.data) ? invRes.data : []);
      setLiveCoils(Array.isArray(coilsRes?.data) ? coilsRes.data : []);
      setLivePrs(Array.isArray(prRes?.data) ? prRes.data : []);
      setLastSyncedAt(new Date().toLocaleTimeString('fa-IR', { hour: '2-digit', minute: '2-digit', second: '2-digit' }));
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : 'خطا در بارگذاری داده‌های واقعی پیش‌بینی مواد');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadLiveProjectionData();
    const onSync = () => {
      void loadLiveProjectionData();
    };
    window.addEventListener('kpims-wip-updated', onSync);
    window.addEventListener('kpims-master-data-updated', onSync);
    return () => {
      window.removeEventListener('kpims-wip-updated', onSync);
      window.removeEventListener('kpims-master-data-updated', onSync);
    };
  }, [loadLiveProjectionData]);

  // Core 100% Real Material Requirement Explosion Engine
  const { projections, unmappedOrders, activeOrderCount } = useMemo(() => {
    const demandMultiplier = 1 + demandSurgePercent / 100 + scrapSurgePercent / 100;
    const todayIso = new Date().toISOString().slice(0, 10);

    // Index parts by id and code
    const partById = new Map<string, Part>();
    const partByCode = new Map<string, Part>();
    liveParts.forEach(p => {
      if (p.id) partById.set(p.id, p);
      if (p.code) partByCode.set(String(p.code).trim().toLowerCase(), p);
    });

    // Index active BOMs by parent partId and parent partCode (supports both bom.components and legacy bom.items)
    const getBomComponents = (bom: any): any[] => {
      if (Array.isArray(bom?.components) && bom.components.length > 0) return bom.components;
      if (Array.isArray(bom?.items) && bom.items.length > 0) return bom.items;
      return [];
    };

    const bomByPartId = new Map<string, any>();
    const bomByPartCode = new Map<string, any>();
    liveBoms.forEach(bom => {
      if (bom?.isActive === false) return;
      const comps = getBomComponents(bom);
      if (comps.length === 0) return;
      const pId = bom.assemblyPartId || bom.parentPartId || bom.finishedPartId;
      const pCode = String(bom.assemblyPartCode || bom.parentPartCode || bom.finishedPartCode || '')
        .trim()
        .toLowerCase();
      if (pId && !bomByPartId.has(pId)) bomByPartId.set(pId, bom);
      if (pCode && !bomByPartCode.has(pCode)) bomByPartCode.set(pCode, bom);
    });

    // Index scheduleItems by moId and moNumber for timeline links
    const scheduleByMoId = new Map<string, MultiPartScheduleItem>();
    const scheduleByMoNum = new Map<string, MultiPartScheduleItem>();
    scheduleItems.forEach(item => {
      if (item.moId) scheduleByMoId.set(item.moId, item);
      if (item.orderCode) scheduleByMoNum.set(item.orderCode, item);
    });

    // Collect real active MOs (remaining > 0 and not completed/closed/cancelled)
    const activeOrders = liveOrders.filter(mo => {
      const st = String(mo.status || '').toUpperCase();
      if (st === 'COMPLETED' || st === 'CLOSED' || st === 'CANCELLED') return false;
      const remaining = Math.max(0, Number(mo.targetQuantity || 0) - Number(mo.completedQuantity || 0));
      return remaining > 0;
    });

    // Map of materialKey -> accumulated demand & metadata
    const demandMap = new Map<
      string,
      {
        code: string;
        name: string;
        grade: string;
        thicknessMm: number;
        widthMm: number;
        unitCode: string;
        unitLabel: string;
        partId?: string;
        isCatalogPart: boolean;
        safetyStockQty: number;
        demandLines: DemandLine[];
      }
    >();

    const unmapped: Array<{ moNumber: string; partCode: string; partName: string; remainingQty: number }> = [];

    const addDemandLine = (
      matKey: string,
      meta: {
        code: string;
        name: string;
        grade: string;
        thicknessMm: number;
        widthMm: number;
        unitCode: string;
        unitLabel: string;
        partId?: string;
        isCatalogPart: boolean;
        safetyStockQty: number;
      },
      line: DemandLine
    ) => {
      let bucket = demandMap.get(matKey);
      if (!bucket) {
        bucket = {
          ...meta,
          demandLines: [],
        };
        demandMap.set(matKey, bucket);
      }
      bucket.demandLines.push(line);
    };

    activeOrders.forEach(mo => {
      const remainingQty = Math.max(0, Number(mo.targetQuantity || 0) - Number(mo.completedQuantity || 0));
      if (remainingQty <= 0) return;

      const partCodeLower = String(mo.partCode || '').trim().toLowerCase();
      const parentPart = partById.get(mo.partId) || partByCode.get(partCodeLower);
      const bom = bomByPartId.get(mo.partId) || bomByPartCode.get(partCodeLower);
      const startDateIso = String((mo as any).plannedStartDate || mo.startDate || mo.createdAt || todayIso).slice(0, 10);
      const endDateIso = String((mo as any).plannedEndDate || mo.dueDate || startDateIso).slice(0, 10);
      const scheduleRef = scheduleByMoId.get(mo.id) || scheduleByMoNum.get(mo.moNumber);

      const bomComponents = bom ? getBomComponents(bom) : [];
      if (bom && bomComponents.length > 0) {
        let emittedAny = false;

        const explodeComponents = (
          componentsList: any[],
          parentMultiplierQty: number,
          bomLabel: string,
          visitedKeys: Set<string>,
          depth: number
        ) => {
          if (depth > 8) return;
          componentsList.forEach((item: any) => {
            const rawQtyPerParent = Number(
              item.quantityPerAssembly ?? item.quantityPerParent ?? item.quantity ?? 0
            );
            const grossWeightKgPerUnit = Number(item.grossWeightKg ?? 0);
            const netWeightKgPerUnit = Number(item.netWeightKg ?? 0);
            if (rawQtyPerParent <= 0 && grossWeightKgPerUnit <= 0) return;

            const scrapPct = Math.max(
              0,
              Number(item.scrapAllowancePercent ?? item.scrapFactorPercent ?? item.scrapRatePercent ?? 0)
            );
            const compCode = String(
              item.componentPartCode || item.partCode || item.componentPartId || ''
            ).trim();
            const compCodeLower = compCode.toLowerCase();
            const compPart =
              partById.get(item.componentPartId) ||
              (compCodeLower ? partByCode.get(compCodeLower) : undefined);

            const visitKey = String(item.componentPartId || compCodeLower || item.id);

            // Multi-level BOM explosion: inline children OR separate child BOM in liveBoms
            const inlineChildren = Array.isArray(item.children) ? item.children : [];
            const linkedChildBom =
              (item.componentPartId ? bomByPartId.get(item.componentPartId) : undefined) ||
              (compCodeLower ? bomByPartCode.get(compCodeLower) : undefined);
            const linkedChildComps = linkedChildBom ? getBomComponents(linkedChildBom) : [];

            const effectiveSubQty =
              parentMultiplierQty * (rawQtyPerParent > 0 ? rawQtyPerParent : 1) * (1 + scrapPct / 100);

            if (inlineChildren.length > 0 && !visitedKeys.has(visitKey)) {
              const nextVisited = new Set(visitedKeys);
              nextVisited.add(visitKey);
              explodeComponents(inlineChildren, effectiveSubQty, bomLabel, nextVisited, depth + 1);
              return;
            }
            if (
              (item.isSubAssembly || item.componentType === 'SUB_ASSEMBLY' || linkedChildComps.length > 0) &&
              linkedChildComps.length > 0 &&
              !visitedKeys.has(visitKey)
            ) {
              const nextVisited = new Set(visitedKeys);
              nextVisited.add(visitKey);
              explodeComponents(
                linkedChildComps,
                effectiveSubQty,
                `${bomLabel} ← ${compCode || linkedChildBom.assemblyPartCode || 'زیرمجموعه'}`,
                nextVisited,
                depth + 1
              );
              return;
            }

            // Leaf material / purchased component calculation
            const compType = String(item.componentType || '').toUpperCase();
            const rawUnit = normalizeUnit(item.unit);
            const partUnit = compPart?.unit ? normalizeUnit(compPart.unit) : null;
            const isNonMassRaw =
              compPart?.category === 'RAW_MATERIAL' && partUnit?.code !== 'KG' && rawUnit.code !== 'KG';
            const isSheetOrKgMaterial =
              (compType === 'RAW_SHEET' && !isNonMassRaw) ||
              (compPart?.category === 'RAW_MATERIAL' && partUnit?.code === 'KG') ||
              partUnit?.code === 'KG' ||
              rawUnit.code === 'KG';

            let unit = rawUnit;
            let effectivePerParent = rawQtyPerParent;
            let grossQty = 0;

            if (isSheetOrKgMaterial && (partUnit?.code === 'KG' || rawUnit.code === 'KG')) {
              unit = { code: 'KG', label: 'کیلوگرم' };
              if (rawUnit.code === 'KG') {
                // If user entered KG directly (e.g., 0.775 kg net + 22.5% scrap or grossWeightKg = 1 kg)
                const perUnitKg =
                  grossWeightKgPerUnit > 0 && grossWeightKgPerUnit >= rawQtyPerParent
                    ? grossWeightKgPerUnit
                    : rawQtyPerParent * (1 + scrapPct / 100);
                effectivePerParent = Math.round(perUnitKg * 10000) / 10000;
                grossQty = Math.round(parentMultiplierQty * perUnitKg * 1000) / 1000;
              } else {
                // User entered unit='PCS' on a KG raw coil (e.g. 1 blank per piece with grossWeightKg = 1 kg)
                const perBlankKg =
                  grossWeightKgPerUnit > 0
                    ? grossWeightKgPerUnit
                    : netWeightKgPerUnit > 0
                      ? netWeightKgPerUnit * (1 + scrapPct / 100)
                      : Number(compPart?.weightPerUnitKg || 0);
                if (perBlankKg > 0) {
                  effectivePerParent = Math.round(rawQtyPerParent * perBlankKg * 10000) / 10000;
                  grossQty = Math.round(parentMultiplierQty * rawQtyPerParent * perBlankKg * 1000) / 1000;
                } else {
                  unit = rawUnit;
                  effectivePerParent = rawQtyPerParent;
                  grossQty = roundQuantityByUom(
                    parentMultiplierQty * rawQtyPerParent * (1 + scrapPct / 100),
                    unit.code
                  );
                }
              }
            } else {
              unit = partUnit || rawUnit;
              effectivePerParent = rawQtyPerParent;
              grossQty = roundQuantityByUom(
                parentMultiplierQty * rawQtyPerParent * (1 + scrapPct / 100),
                unit.code
              );
            }

            if (grossQty <= 0) return;

            const code = compPart?.code || compCode || `CMP-${item.id}`;
            const name = compPart?.name || item.componentPartName || item.partName || code;
            const grade = compPart?.materialGrade || item.materialGrade || '—';
            const thicknessMm = Number(compPart?.thicknessMm || item.thicknessMm || 0);
            const widthMm = Number((compPart as any)?.widthMm || item.widthMm || 0);
            const safetyStockQty = Number(compPart?.minStock || 0);
            const matKey = `PART::${code.toUpperCase()}`;
            const stageTag = item.stageJoinedStepNumber ? ` · OP${item.stageJoinedStepNumber}` : '';

            addDemandLine(
              matKey,
              {
                code,
                name,
                grade,
                thicknessMm,
                widthMm,
                unitCode: unit.code,
                unitLabel: unit.label,
                partId: compPart?.id || item.componentPartId,
                isCatalogPart: Boolean(compPart),
                safetyStockQty,
              },
              {
                moId: mo.id,
                moNumber: mo.moNumber,
                partCode: mo.partCode,
                partName: mo.partName,
                remainingMoQty: remainingQty,
                targetMoQty: Number(mo.targetQuantity || 0),
                qtyPerParent: effectivePerParent,
                scrapFactorPct: scrapPct,
                grossRequiredQty: grossQty,
                sourceType: 'BOM',
                bomCode: `${bomLabel}${stageTag}`,
                startDateIso,
                endDateIso,
                scheduleItemRef: scheduleRef,
              }
            );
            emittedAny = true;
          });
        };

        const rootVisited = new Set<string>([String(mo.partId || partCodeLower)]);
        explodeComponents(
          bomComponents,
          remainingQty,
          bom.version ? `BOM ${bom.version}` : bom.bomCode || 'BOM',
          rootVisited,
          0
        );

        if (emittedAny) return;
      }

      // Fallback ONLY when MO part has real raw-material spec & weightPerUnitKg defined in master data
      const unitWeightKg = Number(parentPart?.weightPerUnitKg || 0);
      const grade = String(parentPart?.materialGrade || '').trim();
      const thk = Number(parentPart?.thicknessMm || 0);
      const width = Number((parentPart as any)?.widthMm || 0);

      if (unitWeightKg > 0 && (grade || thk > 0)) {
        // Try to match an existing raw-material Part in catalog with same grade + thickness
        const matchedSheetPart = liveParts.find(
          p =>
            p.category === 'RAW_MATERIAL' &&
            (!grade || String(p.materialGrade || '').trim().toLowerCase() === grade.toLowerCase()) &&
            (!thk || Math.abs(Number(p.thicknessMm || 0) - thk) < 0.05)
        );
        const grossKg = Math.round(remainingQty * unitWeightKg * 100) / 100;
        const code = matchedSheetPart?.code || `SPEC-${grade || 'STEEL'}-${thk || 0}MM`;
        const name =
          matchedSheetPart?.name ||
          `ورق ${grade || 'فولادی'}${thk > 0 ? ` ضخامت ${toPersianDigits(thk)}mm` : ''}${width > 0 ? ` عرض ${toPersianDigits(width)}mm` : ''}`;
        const matKey = matchedSheetPart ? `PART::${matchedSheetPart.code.toUpperCase()}` : `SPEC::${code.toUpperCase()}`;

        addDemandLine(
          matKey,
          {
            code,
            name,
            grade: matchedSheetPart?.materialGrade || grade || '—',
            thicknessMm: Number(matchedSheetPart?.thicknessMm || thk || 0),
            widthMm: Number((matchedSheetPart as any)?.widthMm || width || 0),
            unitCode: 'KG',
            unitLabel: 'کیلوگرم',
            partId: matchedSheetPart?.id,
            isCatalogPart: Boolean(matchedSheetPart),
            safetyStockQty: Number(matchedSheetPart?.minStock || 0),
          },
          {
            moId: mo.id,
            moNumber: mo.moNumber,
            partCode: mo.partCode,
            partName: mo.partName,
            remainingMoQty: remainingQty,
            targetMoQty: Number(mo.targetQuantity || 0),
            qtyPerParent: unitWeightKg,
            scrapFactorPct: 0,
            grossRequiredQty: grossKg,
            sourceType: 'PART_SPEC',
            startDateIso,
            endDateIso,
            scheduleItemRef: scheduleRef,
          }
        );
      } else {
        unmapped.push({
          moNumber: mo.moNumber,
          partCode: mo.partCode,
          partName: mo.partName,
          remainingQty,
        });
      }
    });

    // Build real open PRs index by partCode / partId
    const openPrStatuses = new Set(['DRAFT', 'SUBMITTED', 'APPROVED', 'ORDERED', 'OPEN', 'PARTIALLY_RECEIVED']);
    const openPrsByCode = new Map<string, OpenPrInfo[]>();
    livePrs.forEach(pr => {
      const status = String(pr.status || '').toUpperCase();
      if (!openPrStatuses.has(status)) return;
      const lines = Array.isArray(pr.lines) && pr.lines.length > 0 ? pr.lines : [pr];
      lines.forEach((ln: any) => {
        const lineCode = String(ln.part?.partNumber || ln.partCode || ln.materialCode || '').trim().toUpperCase();
        if (!lineCode) return;
        const reqQty = Number(ln.requestedQty ?? ln.quantity ?? 0);
        const recQty = Number(ln.receivedQty ?? 0);
        const openQty = Math.max(0, reqQty - recQty);
        if (openQty <= 0) return;
        const arr = openPrsByCode.get(lineCode) || [];
        arr.push({
          prNumber: pr.prNumber || pr.code || pr.id,
          status,
          requestedQty: openQty,
          requiredDate: ln.requiredDate || pr.requiredDate || pr.createdAt || '',
        });
        openPrsByCode.set(lineCode, arr);
      });
    });

    // Compute final projections with REAL warehouse stock (Physical Coils + Inventory Ledger)
    const results: RealMaterialProjection[] = [];

    demandMap.forEach((bucket, matKey) => {
      const codeUpper = bucket.code.toUpperCase();

      // 1. Real Stock Resolution
      let onHandQty = 0;
      let physicalCoilCount = 0;

      if (bucket.unitCode === 'KG') {
        const matchingCoils = liveCoils.filter(c => {
          const rawCoil = c as any;
          const physSt = String(rawCoil.physicalStatus || rawCoil.status || '').toUpperCase();
          if (physSt === 'CONSUMED' || physSt === 'SCRAPPED' || physSt === 'CLOSED') return false;
          const availKg = Number(rawCoil.remainingWeightKg ?? rawCoil.usableWeightKg ?? rawCoil.currentWeightKg ?? 0);
          if (availKg <= 0) return false;
          if (String(c.partCode || '').trim().toUpperCase() === codeUpper) return true;
          if (bucket.partId && c.partId === bucket.partId) return true;
          // Also match by exact grade + thickness (same real coil pool rule)
          const cGrade = String(c.materialGrade || '').trim().toLowerCase();
          const bGrade = String(bucket.grade || '').trim().toLowerCase();
          const gradeOk = Boolean(bGrade && bGrade !== '—' && cGrade && cGrade === bGrade);
          const thkOk =
            bucket.thicknessMm > 0 &&
            Number(c.thicknessMm || 0) > 0 &&
            Math.abs(Number(c.thicknessMm) - bucket.thicknessMm) < 0.05;
          return gradeOk && thkOk;
        });

        physicalCoilCount = matchingCoils.length;
        const coilKg = matchingCoils.reduce((sum, c) => {
          const rawCoil = c as any;
          return sum + Math.max(0, Number(rawCoil.remainingWeightKg ?? rawCoil.usableWeightKg ?? rawCoil.currentWeightKg ?? 0));
        }, 0);

        // Also check ledger inventory if no physical coils matched
        const ledgerKg = liveInventory
          .filter(
            inv =>
              String(inv.partCode || '').trim().toUpperCase() === codeUpper ||
              (bucket.partId && inv.partId === bucket.partId)
          )
          .reduce((sum, inv) => sum + Math.max(0, Number(inv.totalKg || inv.usableQty || 0)), 0);

        onHandQty = Math.round((coilKg > 0 ? coilKg : ledgerKg) * 100) / 100;
      } else {
        onHandQty = Math.round(
          liveInventory
            .filter(
              inv =>
                String(inv.partCode || '').trim().toUpperCase() === codeUpper ||
                (bucket.partId && inv.partId === bucket.partId)
            )
            .reduce((sum, inv) => sum + Math.max(0, Number(inv.usableQty ?? inv.totalQty ?? 0)), 0) * 100
        ) / 100;
      }

      // 2. Open PRs in pipeline
      const openPrs = openPrsByCode.get(codeUpper) || [];
      const openPrQty = Math.round(openPrs.reduce((s, p) => s + p.requestedQty, 0) * 100) / 100;

      // 3. Total Required (Base & What-If Simulated)
      const baseRequiredQty =
        Math.round(bucket.demandLines.reduce((s, l) => s + l.grossRequiredQty, 0) * 100) / 100;
      const simulatedRequiredQty = Math.round(baseRequiredQty * demandMultiplier * 100) / 100;

      // 4. Daily distribution across WORK_DAYS based on each MO's real start/end dates
      const dailyDemands: Record<number, number> = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0, 6: 0 };
      bucket.demandLines.forEach(line => {
        const startDay = getWorkDayIndexFromIso(line.startDateIso);
        const endDay = Math.max(startDay, getWorkDayIndexFromIso(line.endDateIso));
        const span = Math.max(1, endDay - startDay + 1);
        const perDay = (line.grossRequiredQty * demandMultiplier) / span;
        for (let d = startDay; d <= endDay && d <= 6; d++) {
          dailyDemands[d] = (dailyDemands[d] || 0) + perDay;
        }
      });

      let runningBal = onHandQty;
      let stockoutDayIndex: number | null = null;
      const dailyTimelineBalances = WORK_DAYS.map(wd => {
        const dayDemand = Math.round((dailyDemands[wd.index] || 0) * 100) / 100;
        runningBal = Math.round((runningBal - dayDemand) * 100) / 100;
        const isDeficit = runningBal < 0;
        const isBelowSafety = runningBal < bucket.safetyStockQty;
        if (isDeficit && stockoutDayIndex === null) {
          stockoutDayIndex = wd.index;
        }
        return {
          dayIndex: wd.index,
          dayLabel: wd.shortName,
          dailyDemand: dayDemand,
          endingBalance: runningBal,
          isDeficit,
          isBelowSafety,
        };
      });

      const projectedBalanceQty = Math.round((onHandQty + openPrQty - simulatedRequiredQty) * 100) / 100;
      const netShortageQty = projectedBalanceQty < 0 ? Math.abs(projectedBalanceQty) : 0;
      const safetyTargetShortage = Math.max(0, simulatedRequiredQty + bucket.safetyStockQty - (onHandQty + openPrQty));
      const recommendedPrQty = Math.ceil(safetyTargetShortage);

      let riskCategory: 'CRITICAL' | 'WARNING' | 'HEALTHY' = 'HEALTHY';
      if (netShortageQty > 0) {
        riskCategory = 'CRITICAL';
      } else if (bucket.safetyStockQty > 0 && projectedBalanceQty < bucket.safetyStockQty) {
        riskCategory = 'WARNING';
      }

      results.push({
        materialKey: matKey,
        code: bucket.code,
        name: bucket.name,
        grade: bucket.grade,
        thicknessMm: bucket.thicknessMm,
        widthMm: bucket.widthMm,
        unitCode: bucket.unitCode,
        unitLabel: bucket.unitLabel,
        partId: bucket.partId,
        isCatalogPart: bucket.isCatalogPart,
        onHandQty,
        physicalCoilCount,
        openPrQty,
        openPrs,
        safetyStockQty: bucket.safetyStockQty,
        baseRequiredQty,
        simulatedRequiredQty,
        projectedBalanceQty,
        netShortageQty,
        recommendedPrQty,
        riskCategory,
        demandLines: bucket.demandLines,
        dailyTimelineBalances,
        stockoutDayIndex,
      });
    });

    // Sort: CRITICAL first, then WARNING, then HEALTHY, then highest demand
    const riskWeight = { CRITICAL: 0, WARNING: 1, HEALTHY: 2 };
    results.sort((a, b) => {
      if (riskWeight[a.riskCategory] !== riskWeight[b.riskCategory]) {
        return riskWeight[a.riskCategory] - riskWeight[b.riskCategory];
      }
      return b.simulatedRequiredQty - a.simulatedRequiredQty;
    });

    return {
      projections: results,
      unmappedOrders: unmapped,
      activeOrderCount: activeOrders.length,
    };
  }, [liveOrders, liveBoms, liveParts, liveInventory, liveCoils, livePrs, scheduleItems, demandSurgePercent, scrapSurgePercent]);

  // Summary KPIs
  const summaryStats = useMemo(() => {
    const totalMaterials = projections.length;
    const criticalCount = projections.filter(p => p.riskCategory === 'CRITICAL').length;
    const warningCount = projections.filter(p => p.riskCategory === 'WARNING').length;
    const healthyCount = projections.filter(p => p.riskCategory === 'HEALTHY').length;
    const totalDemandKg = projections.filter(p => p.unitCode === 'KG').reduce((s, p) => s + p.simulatedRequiredQty, 0);
    const totalStockKg = projections.filter(p => p.unitCode === 'KG').reduce((s, p) => s + p.onHandQty, 0);
    const totalShortageKg = projections.filter(p => p.unitCode === 'KG').reduce((s, p) => s + p.netShortageQty, 0);
    return {
      totalMaterials,
      criticalCount,
      warningCount,
      healthyCount,
      totalDemandKg: Math.round(totalDemandKg * 10) / 10,
      totalStockKg: Math.round(totalStockKg * 10) / 10,
      totalShortageKg: Math.round(totalShortageKg * 10) / 10,
    };
  }, [projections]);

  // Filtered rows
  const filteredProjections = useMemo(() => {
    return projections.filter(p => {
      if (selectedRiskFilter !== 'ALL' && p.riskCategory !== selectedRiskFilter) return false;
      if (selectedUnitFilter === 'KG' && p.unitCode !== 'KG') return false;
      if (selectedUnitFilter === 'PCS' && p.unitCode === 'KG') return false;
      if (searchTerm.trim()) {
        const q = searchTerm.trim().toLowerCase();
        const hit =
          p.code.toLowerCase().includes(q) ||
          p.name.toLowerCase().includes(q) ||
          p.grade.toLowerCase().includes(q) ||
          p.demandLines.some(
            l =>
              l.moNumber.toLowerCase().includes(q) ||
              l.partCode.toLowerCase().includes(q) ||
              l.partName.toLowerCase().includes(q)
          );
        if (!hit) return false;
      }
      return true;
    });
  }, [projections, selectedRiskFilter, selectedUnitFilter, searchTerm]);

  const handleOpenPrModal = (proj: RealMaterialProjection) => {
    setSelectedForPr(proj);
    setPrCustomQty(String(Math.max(1, proj.recommendedPrQty || Math.ceil(proj.simulatedRequiredQty))));
    const mos = proj.demandLines.map(l => l.moNumber).slice(0, 4).join('، ');
    setPrNote(`تأمین کسری مواد برای دستورات ساخت فعال: ${mos}`);
    setPrFeedback(null);
  };

  const handleConfirmIssuePr = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedForPr) return;
    const qty = Number(prCustomQty.replace(/,/g, ''));
    if (!Number.isFinite(qty) || qty <= 0) {
      setPrFeedback({ type: 'error', text: 'مقدار درخواست خرید باید بزرگ‌تر از صفر باشد.' });
      return;
    }

    setIsSubmittingPr(true);
    setPrFeedback(null);
    try {
      const res = await fetch('/api/mrp/purchase-requisitions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          materialCode: selectedForPr.code,
          materialName: selectedForPr.name,
          materialGrade: selectedForPr.grade !== '—' ? selectedForPr.grade : undefined,
          quantity: qty,
          unit: selectedForPr.unitCode,
          requiredDate: new Date().toISOString(),
          supplySource: 'MARKET_PURCHASE',
          requestedBy: getActiveFactoryUser().displayName,
          notes: prNote.trim() || undefined,
          idempotencyKey: `MRP-PROJ-${selectedForPr.code}-${qty}-${Date.now()}`,
        }),
      });
      const json = await res.json();
      if (!res.ok || !json.success) {
        throw new Error(json.error || 'خطا در ثبت درخواست خرید در پایگاه داده');
      }
      setPrFeedback({
        type: 'success',
        text: json.message || `درخواست خرید «${json.data?.prNumber || ''}» با موفقیت ثبت شد.`,
      });
      setSelectedForPr(null);
      await loadLiveProjectionData();
      window.dispatchEvent(new CustomEvent('kpims-master-data-updated'));
    } catch (err) {
      setPrFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : 'خطای ارتباط با سرور هنگام ثبت درخواست خرید',
      });
    } finally {
      setIsSubmittingPr(false);
    }
  };

  const handleExportCsv = () => {
    const headers = [
      'کد ماده / قطعه',
      'شرح ماده اولیه / جزء BOM',
      'واحد',
      'گرید',
      'ضخامت (mm)',
      'موجودی فعلی انبار',
      'درخواست خرید باز (PR)',
      'نیاز کل دستورات فعال (MO)',
      'مانده پیش‌بینی‌شده',
      'کسری خالص',
      'وضعیت',
      'دستورات ساخت مصرف‌کننده',
    ];
    const rows = projections.map(p => [
      p.code,
      p.name,
      p.unitLabel,
      p.grade,
      p.thicknessMm || '',
      p.onHandQty,
      p.openPrQty,
      p.simulatedRequiredQty,
      p.projectedBalanceQty,
      p.netShortageQty,
      p.riskCategory === 'CRITICAL' ? 'کسری بحرانی' : p.riskCategory === 'WARNING' ? 'زیر نقطه اطمینان' : 'موجودی کافی',
      p.demandLines.map(l => `${l.moNumber} (${l.partCode})`).join(' | '),
    ]);
    exportToCsv(`Real_Material_Projection_${new Date().toISOString().slice(0, 10)}`, headers, rows);
  };

  const handlePrintReport = () => {
    window.print();
  };

  return (
    <FioriDynamicPage
      title="پیش‌بینی واقعی کسری ورق و مواد اولیه (متصل به MO، BOM و موجودی انبار)"
      subtitle="محاسبه خالص نیاز مواد صرفاً از روی دستورات ساخت فعال (MO)، درخت محصول مصوب (BOM)، موجودی فیزیکی کلاف‌ها و درخواست‌های خرید باز (PR)"
      breadcrumbs={[
        { label: 'برنامه‌ریزی و کنترل تولید' },
        { label: 'پیش‌بینی کسری ورق و مواد اولیه' },
      ]}
      headerActions={
        <div className="flex items-center gap-1.5 flex-wrap">
          <button
            type="button"
            onClick={() => void loadLiveProjectionData()}
            disabled={loading}
            className="sap-btn-standard px-2.5 py-1.5 text-xs inline-flex items-center gap-1.5 cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            <span>بروزرسانی زنده</span>
          </button>
          <button
            type="button"
            onClick={() => setIsSimulationOpen(v => !v)}
            className={`px-2.5 py-1.5 text-xs rounded-[var(--fiori-radius-sm)] border inline-flex items-center gap-1.5 cursor-pointer ${
              isSimulationOpen || demandSurgePercent > 0 || scrapSurgePercent > 0
                ? 'bg-[var(--fiori-brand-bg)] border-[var(--fiori-brand-border)] text-[var(--fiori-brand)] font-semibold'
                : 'sap-btn-standard'
            }`}
          >
            <SlidersHorizontal className="w-3.5 h-3.5" />
            <span>شبیه‌سازی حساسیت (What-If)</span>
          </button>
          <button
            type="button"
            onClick={handleExportCsv}
            disabled={projections.length === 0}
            className="sap-btn-standard px-2.5 py-1.5 text-xs inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
          >
            <Download className="w-3.5 h-3.5" />
            <span>اکسل CSV</span>
          </button>
          <button
            type="button"
            onClick={handlePrintReport}
            disabled={filteredProjections.length === 0}
            className="sap-btn-standard px-2.5 py-1.5 text-xs inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
          >
            <Printer className="w-3.5 h-3.5" />
            <span>چاپ گزارش</span>
          </button>
        </div>
      }
      kpiStrip={
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 text-xs tabular-nums">
          <div className="p-3 rounded-[var(--fiori-radius-sm)] bg-[var(--fiori-bg-surface)] border border-[var(--fiori-border-default)]">
            <div className="text-[11px] text-[var(--fiori-text-secondary)]">دستورات ساخت فعال (MO)</div>
            <div className="text-lg font-mono font-bold text-[var(--fiori-brand)] mt-0.5">
              {toPersianDigits(activeOrderCount)}
            </div>
            <div className="text-[10px] text-[var(--fiori-text-muted)]">
              {lastSyncedAt ? `آخرین همگام‌سازی: ${lastSyncedAt}` : 'متصل به پایگاه داده'}
            </div>
          </div>
          <div className="p-3 rounded-[var(--fiori-radius-sm)] bg-[var(--fiori-bg-surface)] border border-[var(--fiori-border-default)]">
            <div className="text-[11px] text-[var(--fiori-text-secondary)]">اقلام ماده اولیه درگیر</div>
            <div className="text-lg font-mono font-bold text-[var(--fiori-text-primary)] mt-0.5">
              {toPersianDigits(summaryStats.totalMaterials)}
            </div>
            <div className="text-[10px] text-[var(--fiori-text-muted)]">
              کافی: {toPersianDigits(summaryStats.healthyCount)} · هشدار: {toPersianDigits(summaryStats.warningCount)}
            </div>
          </div>
          <div className="p-3 rounded-[var(--fiori-radius-sm)] bg-[var(--fiori-bg-surface)] border border-[var(--fiori-border-default)]">
            <div className="text-[11px] text-[var(--fiori-text-secondary)]">اقلام دارای کسری قطعی</div>
            <div
              className={`text-lg font-mono font-bold mt-0.5 ${
                summaryStats.criticalCount > 0 ? 'text-[var(--fiori-negative)]' : 'text-[var(--fiori-positive)]'
              }`}
            >
              {toPersianDigits(summaryStats.criticalCount)}
            </div>
            <div className="text-[10px] text-[var(--fiori-text-muted)]">
              {summaryStats.totalShortageKg > 0
                ? `کسری ورق: ${formatNumber(summaryStats.totalShortageKg)} کیلوگرم`
                : 'بدون کسری وزنی'}
            </div>
          </div>
          <div className="p-3 rounded-[var(--fiori-radius-sm)] bg-[var(--fiori-bg-surface)] border border-[var(--fiori-border-default)]">
            <div className="text-[11px] text-[var(--fiori-text-secondary)]">موجودی ورق در برابر نیاز</div>
            <div
              className={`text-lg font-mono font-bold mt-0.5 ${
                summaryStats.totalStockKg >= summaryStats.totalDemandKg
                  ? 'text-[var(--fiori-positive)]'
                  : 'text-[var(--fiori-critical)]'
              }`}
            >
              {formatNumber(summaryStats.totalStockKg)} kg
            </div>
            <div className="text-[10px] text-[var(--fiori-text-muted)]">
              کل نیاز ورق MOها: {formatNumber(summaryStats.totalDemandKg)} کیلوگرم
            </div>
          </div>
        </div>
      }
    >
      <div className="space-y-3" dir="rtl">
        {loadError && (
          <FioriMessageStrip tone="error" onClose={() => setLoadError(null)}>
            {loadError}
          </FioriMessageStrip>
        )}

        {prFeedback && (
          <FioriMessageStrip
            tone={prFeedback.type === 'success' ? 'success' : 'error'}
            onClose={() => setPrFeedback(null)}
          >
            {prFeedback.text}
          </FioriMessageStrip>
        )}

        {unmappedOrders.length > 0 && (
          <FioriMessageStrip tone="warning">
            <div className="space-y-1 text-xs">
              <div className="font-bold">
                {toPersianDigits(unmappedOrders.length)} دستور ساخت فعال فاقد درخت محصول (BOM) یا وزن واحد/مشخصات ورق هستند و در محاسبه کسری مواد لحاظ نشده‌اند:
              </div>
              <div className="flex flex-wrap gap-1.5 pt-0.5">
                {unmappedOrders.slice(0, 8).map(u => (
                  <button
                    key={u.moNumber}
                    type="button"
                    onClick={() => traceDocument(u.moNumber, 'WIP_TRACEABILITY')}
                    className="px-2 py-0.5 rounded bg-white border border-[var(--fiori-critical-border)] text-[11px] font-mono hover:underline cursor-pointer"
                  >
                    {u.moNumber} — {u.partName} ({u.partCode})
                  </button>
                ))}
              </div>
            </div>
          </FioriMessageStrip>
        )}

        {/* Optional What-If Simulation Drawer (applies only to real demand) */}
        {isSimulationOpen && (
          <div className="p-3.5 bg-[var(--fiori-bg-surface)] border border-[var(--fiori-brand-border)] rounded-[var(--fiori-radius-sm)] grid grid-cols-1 md:grid-cols-3 gap-4 text-xs">
            <div>
              <div className="flex items-center justify-between mb-1">
                <label className="font-semibold text-[var(--fiori-text-primary)]">افزایش احتمالی تیراژ برنامه</label>
                <span className="font-mono font-bold text-[var(--fiori-brand)]">+{toPersianDigits(demandSurgePercent)}٪</span>
              </div>
              <input
                type="range"
                min={0}
                max={50}
                step={5}
                value={demandSurgePercent}
                onChange={e => setDemandSurgePercent(Number(e.target.value))}
                className="w-full accent-[#007cc0]"
              />
            </div>
            <div>
              <div className="flex items-center justify-between mb-1">
                <label className="font-semibold text-[var(--fiori-text-primary)]">ضریب احتیاط ضایعات اضافی</label>
                <span className="font-mono font-bold text-[var(--fiori-critical)]">+{toPersianDigits(scrapSurgePercent)}٪</span>
              </div>
              <input
                type="range"
                min={0}
                max={15}
                step={1}
                value={scrapSurgePercent}
                onChange={e => setScrapSurgePercent(Number(e.target.value))}
                className="w-full accent-[#e9730c]"
              />
            </div>
            <div className="flex items-end justify-end">
              <button
                type="button"
                onClick={() => {
                  setDemandSurgePercent(0);
                  setScrapSurgePercent(0);
                }}
                className="sap-btn-standard px-3 py-1.5 text-xs cursor-pointer"
              >
                بازگشت به اعداد واقعی بدون شبیه‌سازی
              </button>
            </div>
          </div>
        )}

        {/* Filter Toolbar */}
        <FioriToolbar
          startContent={
            <div className="flex items-center gap-2 flex-wrap">
              <div className="relative min-w-[230px]">
                <Search className="w-3.5 h-3.5 text-[var(--fiori-text-muted)] absolute right-2.5 top-2" />
                <input
                  type="text"
                  value={searchTerm}
                  onChange={e => setSearchTerm(e.target.value)}
                  placeholder="جستجوی کد ماده، نام ورق، شماره MO یا قطعه..."
                  className="fiori-input w-full pr-8 pl-2.5 py-1.5 text-xs"
                />
              </div>

              <div className="flex items-center gap-1">
                {(
                  [
                    { id: 'ALL', label: `همه (${toPersianDigits(summaryStats.totalMaterials)})` },
                    { id: 'CRITICAL', label: `کسری بحرانی (${toPersianDigits(summaryStats.criticalCount)})` },
                    { id: 'WARNING', label: `زیر ذخیره اطمینان (${toPersianDigits(summaryStats.warningCount)})` },
                    { id: 'HEALTHY', label: `کافی (${toPersianDigits(summaryStats.healthyCount)})` },
                  ] as const
                ).map(btn => (
                  <button
                    key={btn.id}
                    type="button"
                    onClick={() => setSelectedRiskFilter(btn.id)}
                    className={`px-2.5 py-1 rounded-[var(--fiori-radius-sm)] text-[11px] font-semibold border cursor-pointer transition ${
                      selectedRiskFilter === btn.id
                        ? 'bg-[var(--fiori-brand)] text-white border-[var(--fiori-brand)]'
                        : 'bg-[var(--fiori-bg-surface)] text-[var(--fiori-text-primary)] border-[var(--fiori-border-default)] hover:bg-[var(--fiori-bg-subtle)]'
                    }`}
                  >
                    {btn.label}
                  </button>
                ))}
              </div>
            </div>
          }
          endContent={
            <div className="flex items-center gap-1.5 text-xs flex-wrap">
              <span className="text-[var(--fiori-text-secondary)]">واحد:</span>
              {(
                [
                  { id: 'ALL', label: 'همه' },
                  { id: 'KG', label: 'ورق / وزنی (kg)' },
                  { id: 'PCS', label: 'قطعات / اتصالات (عدد)' },
                ] as const
              ).map(u => (
                <button
                  key={u.id}
                  type="button"
                  onClick={() => setSelectedUnitFilter(u.id)}
                  className={`px-2 py-1 rounded-[var(--fiori-radius-sm)] text-[11px] border cursor-pointer ${
                    selectedUnitFilter === u.id
                      ? 'bg-[var(--fiori-brand-bg)] text-[var(--fiori-brand)] border-[var(--fiori-brand-border)] font-semibold'
                      : 'bg-white text-[var(--fiori-text-secondary)] border-[var(--fiori-border-default)]'
                  }`}
                >
                  {u.label}
                </button>
              ))}
              <ClearFiltersButton
                size="xs"
                visible={
                  Boolean(searchTerm.trim()) ||
                  selectedRiskFilter !== 'ALL' ||
                  selectedUnitFilter !== 'ALL'
                }
                onClick={() => {
                  setSearchTerm('');
                  setSelectedRiskFilter('ALL');
                  setSelectedUnitFilter('ALL');
                }}
              />
            </div>
          }
        />

        {/* Main Matrix Table or Honest Empty State */}
        {loading ? (
          <div className="p-8 text-center text-xs text-[var(--fiori-text-secondary)] bg-[var(--fiori-bg-surface)] border border-[var(--fiori-border-default)] rounded-[var(--fiori-radius-sm)]">
            در حال محاسبه ماتریس نیاز مواد از روی دستورات ساخت فعال، درخت محصول (BOM) و موجودی انبار...
          </div>
        ) : filteredProjections.length === 0 ? (
          <div className="bg-[var(--fiori-bg-surface)] border border-[var(--fiori-border-default)] rounded-[var(--fiori-radius-sm)] p-6">
            <EmptyState
              variant="CUSTOM"
              icon={Boxes}
              title={
                projections.length === 0
                  ? 'هیچ تقاضای ماده اولیه از دستورات ساخت فعال یافت نشد'
                  : 'ماده‌ای با این فیلتر جستجو یافت نشد'
              }
              description={
                projections.length === 0
                  ? 'برای نمایش پیش‌بینی واقعی کسری ورق و قطعات مصرفی، ابتدا یک دستور ساخت (MO) فعال صادر کنید و برای قطعه مربوطه ساختار درخت محصول (BOM) یا مشخصات وزن/ورق تعریف نمایید.'
                  : 'فیلتر وضعیت یا عبارت جستجو را تغییر دهید.'
              }
              actionLabel={projections.length === 0 ? 'رفتن به بخش برنامه‌ریزی و BOM' : undefined}
              onAction={projections.length === 0 ? () => navigate({ tab: 'planning' }) : undefined}
            />
          </div>
        ) : (
          <div className="bg-[var(--fiori-bg-surface)] border border-[var(--fiori-border-default)] rounded-[var(--fiori-radius-sm)] overflow-hidden">
            <div className="overflow-x-auto">
              <table className="sap-table-compact w-full text-right text-xs">
                <thead className="bg-[var(--fiori-bg-subtle)] border-b border-[var(--fiori-border-default)] text-[var(--fiori-text-secondary)]">
                  <tr>
                    <th className="w-8"></th>
                    <th>ماده اولیه / جزء BOM</th>
                    <th className="w-28">موجودی انبار</th>
                    <th className="w-28">درخواست خرید باز</th>
                    <th className="w-28">نیاز کل MOها</th>
                    <th className="w-32">مانده / کسری خالص</th>
                    {WORK_DAYS.map(wd => (
                      <th key={wd.index} className="w-20 text-center">
                        {wd.shortName}
                      </th>
                    ))}
                    <th className="w-28">وضعیت</th>
                    <th className="w-36 text-left">اقدام تدارکات</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--fiori-border-subtle)] tabular-nums">
                  {filteredProjections.map(proj => {
                    const isExpanded = expandedMaterialKey === proj.materialKey;
                    return (
                      <React.Fragment key={proj.materialKey}>
                        <tr className="hover:bg-[#f5faff] transition-colors">
                          <td className="text-center">
                            <button
                              type="button"
                              onClick={() => setExpandedMaterialKey(isExpanded ? null : proj.materialKey)}
                              className="p-1 rounded hover:bg-[var(--fiori-bg-subtle)] text-[var(--fiori-text-secondary)] cursor-pointer"
                              title="مشاهده جزئیات دستورات ساخت مصرف‌کننده و ردیابی BOM"
                            >
                              {isExpanded ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronRight className="w-3.5 h-3.5" />}
                            </button>
                          </td>

                          <td className="min-w-[230px]">
                            <div className="font-semibold text-[var(--fiori-text-primary)]">{proj.name}</div>
                            <div className="flex items-center gap-2 text-[10px] text-[var(--fiori-text-secondary)] mt-0.5 flex-wrap">
                              <span className="font-mono font-bold text-[var(--fiori-brand)]">{proj.code}</span>
                              {proj.grade !== '—' && <span>گرید: {proj.grade}</span>}
                              {proj.thicknessMm > 0 && <span>ضخامت: {toPersianDigits(proj.thicknessMm)}mm</span>}
                              <span>· {toPersianDigits(proj.demandLines.length)} دستور ساخت</span>
                            </div>
                          </td>

                          <td>
                            <div className="font-mono font-bold text-[var(--fiori-text-primary)]">
                              {formatNumber(proj.onHandQty)}{' '}
                              <span className="text-[10px] font-normal text-[var(--fiori-text-muted)]">{proj.unitLabel}</span>
                            </div>
                            {proj.physicalCoilCount > 0 && (
                              <div className="text-[10px] text-[var(--fiori-text-secondary)]">
                                {toPersianDigits(proj.physicalCoilCount)} کلاف فیزیکی
                              </div>
                            )}
                          </td>

                          <td>
                            {proj.openPrQty > 0 ? (
                              <div>
                                <div className="font-mono font-semibold text-[var(--fiori-brand)]">
                                  +{formatNumber(proj.openPrQty)} {proj.unitLabel}
                                </div>
                                <div className="text-[10px] text-[var(--fiori-text-secondary)]">
                                  {toPersianDigits(proj.openPrs.length)} فقره PR باز
                                </div>
                              </div>
                            ) : (
                              <span className="text-[11px] text-[var(--fiori-text-muted)]">—</span>
                            )}
                          </td>

                          <td>
                            <div className="font-mono font-bold text-[var(--fiori-text-primary)]">
                              {formatNumber(proj.simulatedRequiredQty)}{' '}
                              <span className="text-[10px] font-normal text-[var(--fiori-text-muted)]">{proj.unitLabel}</span>
                            </div>
                            {(demandSurgePercent > 0 || scrapSurgePercent > 0) && (
                              <div className="text-[10px] text-[var(--fiori-text-muted)]">
                                پایه: {formatNumber(proj.baseRequiredQty)}
                              </div>
                            )}
                          </td>

                          <td>
                            {proj.netShortageQty > 0 ? (
                              <div className="font-mono font-bold text-[var(--fiori-negative)]">
                                -{formatNumber(proj.netShortageQty)} {proj.unitLabel}
                              </div>
                            ) : (
                              <div className="font-mono font-bold text-[var(--fiori-positive)]">
                                +{formatNumber(proj.projectedBalanceQty)} {proj.unitLabel}
                              </div>
                            )}
                            {proj.safetyStockQty > 0 && (
                              <div className="text-[10px] text-[var(--fiori-text-muted)]">
                                ذخیره اطمینان: {formatNumber(proj.safetyStockQty)}
                              </div>
                            )}
                          </td>

                          {proj.dailyTimelineBalances.map(day => (
                            <td key={day.dayIndex} className="text-center font-mono text-[11px]">
                              <div
                                className={`px-1.5 py-0.5 rounded-[var(--fiori-radius-sm)] ${
                                  day.isDeficit
                                    ? 'bg-[var(--fiori-negative-bg)] text-[var(--fiori-negative)] font-bold'
                                    : day.isBelowSafety
                                      ? 'bg-[var(--fiori-critical-bg)] text-[var(--fiori-critical)] font-semibold'
                                      : 'text-[var(--fiori-text-primary)]'
                                }`}
                                title={`مصرف ${day.dayLabel}: ${formatNumber(day.dailyDemand)} ${proj.unitLabel}`}
                              >
                                {formatNumber(day.endingBalance)}
                              </div>
                              {day.dailyDemand > 0 && (
                                <div className="text-[9px] text-[var(--fiori-text-muted)]">
                                  -{formatNumber(day.dailyDemand)}
                                </div>
                              )}
                            </td>
                          ))}

                          <td>
                            <FioriObjectStatus
                              tone={
                                proj.riskCategory === 'CRITICAL'
                                  ? 'negative'
                                  : proj.riskCategory === 'WARNING'
                                    ? 'critical'
                                    : 'positive'
                              }
                              label={
                                proj.riskCategory === 'CRITICAL'
                                  ? 'کسری قطعی'
                                  : proj.riskCategory === 'WARNING'
                                    ? 'زیر ذخیره اطمینان'
                                    : 'موجودی کافی'
                              }
                            />
                          </td>

                          <td className="text-left">
                            {proj.isCatalogPart ? (
                              <button
                                type="button"
                                onClick={() => handleOpenPrModal(proj)}
                                className={`px-2.5 py-1 rounded-[var(--fiori-radius-sm)] text-[11px] font-semibold inline-flex items-center gap-1 cursor-pointer ${
                                  proj.riskCategory === 'CRITICAL'
                                    ? 'bg-[var(--fiori-negative)] text-white hover:opacity-90'
                                    : 'sap-btn-standard'
                                }`}
                              >
                                <ShoppingCart className="w-3 h-3" />
                                <span>صدور PR</span>
                              </button>
                            ) : (
                              <span
                                className="text-[10px] text-[var(--fiori-text-muted)] inline-flex items-center gap-1"
                                title="برای صدور PR، این ورق را به عنوان قطعه ماده اولیه در اطلاعات پایه ثبت کنید"
                              >
                                <Info className="w-3 h-3" />
                                <span>خارج از کاتالوگ</span>
                              </span>
                            )}
                          </td>
                        </tr>

                        {/* Expanded Real Demand Traceability Panel */}
                        {isExpanded && (
                          <tr className="bg-[var(--fiori-bg-subtle)]">
                            <td colSpan={7 + WORK_DAYS.length} className="p-3.5">
                              <div className="space-y-3">
                                <div className="flex items-center justify-between flex-wrap gap-2">
                                  <div className="flex items-center gap-1.5 font-bold text-xs text-[var(--fiori-text-primary)]">
                                    <Layers className="w-3.5 h-3.5 text-[var(--fiori-brand)]" />
                                    <span>منبع دقیق تقاضا — دستورات ساخت (MO) و خطوط BOM مصرف‌کننده «{proj.name}»</span>
                                  </div>
                                  {proj.openPrs.length > 0 && (
                                    <div className="flex items-center gap-1.5 text-[11px]">
                                      <Clock className="w-3.5 h-3.5 text-[var(--fiori-brand)]" />
                                      <span className="text-[var(--fiori-text-secondary)]">درخواست‌های خرید باز:</span>
                                      {proj.openPrs.map(pr => (
                                        <span
                                          key={pr.prNumber}
                                          className="px-2 py-0.5 rounded bg-white border border-[var(--fiori-brand-border)] font-mono text-[var(--fiori-brand)]"
                                        >
                                          {pr.prNumber} ({formatNumber(pr.requestedQty)} {proj.unitLabel})
                                        </span>
                                      ))}
                                    </div>
                                  )}
                                </div>

                                <div className="overflow-x-auto bg-white border border-[var(--fiori-border-default)] rounded-[var(--fiori-radius-sm)]">
                                  <table className="sap-table-compact w-full text-right text-[11px]">
                                    <thead className="bg-[var(--fiori-bg-subtle)] text-[var(--fiori-text-secondary)]">
                                      <tr>
                                        <th>شماره دستور (MO)</th>
                                        <th>قطعه نهایی / زیرمجموعه</th>
                                        <th>منبع محاسبه</th>
                                        <th>مانده تولید MO</th>
                                        <th>ضریب مصرف</th>
                                        <th>پرت BOM</th>
                                        <th>نیاز کل ({proj.unitLabel})</th>
                                        <th>بازه برنامه</th>
                                        <th className="text-left">رهگیری</th>
                                      </tr>
                                    </thead>
                                    <tbody className="divide-y divide-[var(--fiori-border-subtle)] tabular-nums">
                                      {proj.demandLines.map((line, idx) => (
                                        <tr key={`${line.moId}-${idx}`} className="hover:bg-[#f5faff]">
                                          <td className="font-mono font-bold text-[var(--fiori-brand)]">{line.moNumber}</td>
                                          <td>
                                            <span className="font-semibold text-[var(--fiori-text-primary)]">{line.partName}</span>{' '}
                                            <span className="font-mono text-[10px] text-[var(--fiori-text-muted)]">({line.partCode})</span>
                                          </td>
                                          <td>
                                            <span
                                              className={`px-1.5 py-0.5 rounded text-[10px] font-semibold border ${
                                                line.sourceType === 'BOM'
                                                  ? 'bg-[var(--fiori-positive-bg)] text-[var(--fiori-positive)] border-[var(--fiori-positive-border)]'
                                                  : 'bg-[var(--fiori-critical-bg)] text-[var(--fiori-critical)] border-[var(--fiori-critical-border)]'
                                              }`}
                                            >
                                              {line.sourceType === 'BOM'
                                                ? `BOM مصوب (${line.bomCode})`
                                                : 'مشخصات فنی قطعه (بدون BOM)'}
                                            </span>
                                          </td>
                                          <td className="font-mono">
                                            {formatNumber(line.remainingMoQty)} / {formatNumber(line.targetMoQty)}
                                          </td>
                                          <td className="font-mono">{formatNumber(line.qtyPerParent)}</td>
                                          <td className="font-mono">{toPersianDigits(line.scrapFactorPct)}٪</td>
                                          <td className="font-mono font-bold text-[var(--fiori-text-primary)]">
                                            {formatNumber(line.grossRequiredQty)}
                                          </td>
                                          <td className="font-mono text-[10px] text-[var(--fiori-text-secondary)]">
                                            {formatToJalali(line.startDateIso)} تا {formatToJalali(line.endDateIso)}
                                          </td>
                                          <td className="text-left">
                                            <button
                                              type="button"
                                              onClick={() => {
                                                if (line.scheduleItemRef && onOpenOrderTimeline) {
                                                  onOpenOrderTimeline(line.scheduleItemRef);
                                                } else {
                                                  traceDocument(line.moNumber, 'WIP_TRACEABILITY');
                                                }
                                              }}
                                              className="inline-flex items-center gap-1 text-[var(--fiori-brand)] hover:underline cursor-pointer"
                                            >
                                              <ExternalLink className="w-3 h-3" />
                                              <span>پرونده MO</span>
                                            </button>
                                          </td>
                                        </tr>
                                      ))}
                                    </tbody>
                                  </table>
                                </div>
                              </div>
                            </td>
                          </tr>
                        )}
                      </React.Fragment>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </div>

      {/* Real Purchase Requisition (PR) Dialog wired to POST /api/mrp/purchase-requisitions */}
      <FioriDialog
        isOpen={Boolean(selectedForPr)}
        onClose={() => !isSubmittingPr && setSelectedForPr(null)}
        title="صدور درخواست خرید واقعی (PR) در سیستم تدارکات"
        subtitle={
          selectedForPr
            ? `${selectedForPr.name} (${selectedForPr.code}) — کسری خالص: ${formatNumber(selectedForPr.netShortageQty)} ${selectedForPr.unitLabel}`
            : ''
        }
        icon={<ShoppingCart className="w-4 h-4" />}
        tone={selectedForPr?.riskCategory === 'CRITICAL' ? 'danger' : 'brand'}
        size="md"
        disableClose={isSubmittingPr}
        footer={
          <>
            <button
              type="button"
              onClick={() => setSelectedForPr(null)}
              disabled={isSubmittingPr}
              className="sap-btn-standard px-3.5 py-1.5 text-xs cursor-pointer"
            >
              انصراف
            </button>
            <button
              type="submit"
              form="real-mrp-pr-form"
              disabled={isSubmittingPr}
              className="sap-btn-emphasized px-4 py-1.5 text-xs inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
            >
              <CheckCircle2 className="w-3.5 h-3.5" />
              <span>{isSubmittingPr ? 'در حال ثبت در دیتابیس...' : 'ثبت قطعی درخواست خرید (PR)'}</span>
            </button>
          </>
        }
      >
        {selectedForPr && (
          <form id="real-mrp-pr-form" onSubmit={handleConfirmIssuePr} className="space-y-3 text-xs">
            <div className="p-3 bg-[var(--fiori-bg-subtle)] border border-[var(--fiori-border-default)] rounded-[var(--fiori-radius-sm)] grid grid-cols-3 gap-2 tabular-nums">
              <div>
                <div className="text-[10px] text-[var(--fiori-text-secondary)]">موجودی فعلی انبار</div>
                <div className="font-mono font-bold text-[var(--fiori-text-primary)]">
                  {formatNumber(selectedForPr.onHandQty)} {selectedForPr.unitLabel}
                </div>
              </div>
              <div>
                <div className="text-[10px] text-[var(--fiori-text-secondary)]">نیاز کل MOهای فعال</div>
                <div className="font-mono font-bold text-[var(--fiori-text-primary)]">
                  {formatNumber(selectedForPr.simulatedRequiredQty)} {selectedForPr.unitLabel}
                </div>
              </div>
              <div>
                <div className="text-[10px] text-[var(--fiori-text-secondary)]">پیشنهاد خرید</div>
                <div className="font-mono font-bold text-[var(--fiori-negative)]">
                  {formatNumber(selectedForPr.recommendedPrQty)} {selectedForPr.unitLabel}
                </div>
              </div>
            </div>

            <div className="space-y-1">
              <label className="font-semibold text-[var(--fiori-text-primary)] block">
                مقدار درخواست خرید ({selectedForPr.unitLabel}) <span className="text-[var(--fiori-negative)]">*</span>
              </label>
              <input
                type="number"
                min="1"
                step="any"
                required
                value={prCustomQty}
                onChange={e => setPrCustomQty(e.target.value)}
                className="fiori-input w-full p-2 font-mono font-bold text-left"
              />
            </div>

            <div className="space-y-1">
              <label className="font-semibold text-[var(--fiori-text-primary)] block">توضیحات تدارکات</label>
              <textarea
                rows={2}
                value={prNote}
                onChange={e => setPrNote(e.target.value)}
                className="fiori-input w-full p-2"
              />
            </div>

            <div className="p-2.5 rounded bg-[var(--fiori-brand-bg)] border border-[var(--fiori-brand-border)] text-[11px] text-[var(--fiori-brand)] flex items-start gap-2">
              <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>
                این درخواست خرید مستقیماً در جدول <strong>PurchaseRequisition</strong> پایگاه داده ثبت شده و بلافاصله در ماژول تدارکات و محاسبات کسری همین صفحه به‌روزرسانی می‌شود.
              </span>
            </div>
          </form>
        )}
      </FioriDialog>
    </FioriDynamicPage>
  );
};
