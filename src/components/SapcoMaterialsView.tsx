import React, { useState, useEffect, useMemo } from 'react';
import {
  Layers,
  Plus,
  Scale,
  Search,
  CheckCircle2,
  Clock,
  Download,
  Trash2,
  X,
  Settings,
  GitBranch,
  Link2,
  Compass,
  Tag,
  FileCheck2,
} from 'lucide-react';
import {
  SapcoCoilReceipt,
  Part,
  LinkedCoilProductionBatch,
} from '../types/inventory';
import {
  formatNumber,
  formatWeightKg,
  toPersianDigits,
  exportToCsv,
} from '../utils/formatters';
import { InventoryModuleSkeleton } from './ui/Skeleton';
import { SearchableSelect } from './common/SearchableSelect';
import { formatToJalali } from '../utils/jalali';
import { useErpRouter } from '../context/RouterContext';
import { InlinePageGuideButton } from './common/PageGuideSystem';
import {
  FioriDynamicPage,
  FioriKpiStrip,
  FioriDataTable,
  FioriTableColumn,
  FioriObjectStatus,
  FioriMessageStrip,
  FioriDialog,
} from './fiori/ui';

interface SapcoMaterialsViewProps {
  coils: SapcoCoilReceipt[];
  parts: Part[];
  onRefresh: () => Promise<void>;
  loading: boolean;
  onNavigateToDashboardOrder?: () => void;
  embedded?: boolean;
}

const DEFAULT_HEAT_LINKS: Record<
  string,
  {
    heatNumber: string;
    batchNumber: string;
    linkedProductionBatches: LinkedCoilProductionBatch[];
  }
> = {
  '0': {
    heatNumber: 'HT-99412-MOB',
    batchNumber: 'BCH-SAP-ECU-101',
    linkedProductionBatches: [
      {
        batchCode: 'BCH-PRD-ECU-MAIN',
        moCode: 'MO-ECU-MAIN-01',
        partCode: 'WIP-ECU-MAIN-BRK',
        partName: 'صفحه براکت اصلی ضدسرقت رایانه موتور',
        allocatedKg: 1500,
        targetQtyPcs: 1500,
        linkedAt: formatToJalali(new Date()),
      },
      {
        batchCode: 'BCH-PRD-ECU-COMP',
        moCode: 'MO-ECU-COMP-01',
        partCode: 'WIP-ECU-COMP-BRK',
        partName: 'قطعه مکمل براکت ضدسرقت رایانه موتور',
        allocatedKg: 720,
        targetQtyPcs: 1500,
        linkedAt: formatToJalali(new Date()),
      },
    ],
  },
  '1': {
    heatNumber: 'HT-99415-MOB',
    batchNumber: 'BCH-SAP-ECU-102',
    linkedProductionBatches: [
      {
        batchCode: 'BCH-PRD-ECU-ASY',
        moCode: 'MO-ECU-ASY-01',
        partCode: 'SAPCO-ASY-ECU-BRK-01',
        partName: 'مجموعه براکت ضدسرقت رایانه موتور (ECU)',
        allocatedKg: 2220,
        targetQtyPcs: 1500,
        linkedAt: formatToJalali(new Date()),
      },
    ],
  },
};

export const SapcoMaterialsView: React.FC<SapcoMaterialsViewProps> = ({
  coils,
  parts,
  onRefresh,
  loading,
  embedded = false,
}) => {
  const { traceDocument } = useErpRouter();
  const [searchTerm, setSearchTerm] = useState('');
  const [gradeFilter, setGradeFilter] = useState('ALL');
  const [showModal, setShowModal] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [toastNotice, setToastNotice] = useState<{
    title: string;
    detail: string;
  } | null>(null);

  // Persisted Heat/Batch & Production Batch Link Map
  const [coilBatchLinks, setCoilBatchLinks] = useState<
    Record<
      string,
      {
        heatNumber: string;
        batchNumber: string;
        linkedProductionBatches: LinkedCoilProductionBatch[];
      }
    >
  >(() => {
    try {
      const saved = localStorage.getItem('kpims_sapco_coil_batch_links_v3');
      if (saved) return JSON.parse(saved);
    } catch {
      // ignore
    }
    return {};
  });

  const saveCoilBatchLinks = (
    next: Record<
      string,
      {
        heatNumber: string;
        batchNumber: string;
        linkedProductionBatches: LinkedCoilProductionBatch[];
      }
    >
  ) => {
    setCoilBatchLinks(next);
    try {
      localStorage.setItem('kpims_sapco_coil_batch_links_v3', JSON.stringify(next));
    } catch {
      // ignore
    }
  };

  // Dynamic Steel Grades Management
  const [materialGradesList, setMaterialGradesList] = useState<
    Array<{ code: string; name: string; standard?: string; yieldStrengthMpa?: number }>
  >([
    { code: 'DC01A', name: 'DC01A (فرم‌پذیر استاندارد)', standard: 'EN 10130' },
    { code: 'DC04', name: 'DC04 (کشش عمیق)', standard: 'EN 10130' },
    { code: 'ST14', name: 'ST14 (نورد سرد فوق کشش)', standard: 'DIN 1623' },
    { code: 'ST12', name: 'ST12 (کشش معمولی)', standard: 'DIN 1623' },
    { code: 'DX51D', name: 'DX51D (گالوانیزه)', standard: 'EN 10346' },
    { code: 'ST37', name: 'ST37 (ساختمانی/شاسی)', standard: 'DIN 17100' },
  ]);
  const [isGradeModalOpen, setIsGradeModalOpen] = useState(false);
  const [newGradeCode, setNewGradeCode] = useState('');
  const [newGradeName, setNewGradeName] = useState('');
  const [newGradeStandard, setNewGradeStandard] = useState('');

  // Form State for New Coil Receipt (with Batch & Heat Number!)
  const [receiptNumber, setReceiptNumber] = useState('');
  const [coilNumber, setCoilNumber] = useState('');
  const [batchNumber, setBatchNumber] = useState('');
  const [heatNumber, setHeatNumber] = useState('');
  const [selectedPartId, setSelectedPartId] = useState('');
  const [materialGrade, setMaterialGrade] = useState('DC01A');
  const [thicknessMm, setThicknessMm] = useState<number>(2.0);
  const [widthMm, setWidthMm] = useState<number>(1140);
  const [receivedWeightKg, setReceivedWeightKg] = useState<number>(8450);
  const [initialLinkedMoCode, setInitialLinkedMoCode] = useState<string>('');

  // Modal for Linking an Existing Coil/Heat to a Production Batch (MO)
  const [linkingCoil, setLinkingCoil] = useState<SapcoCoilReceipt | null>(null);
  const [selectedMoForLink, setSelectedMoForLink] = useState<string>('');
  const [linkProductionBatchCode, setLinkProductionBatchCode] = useState<string>('');
  const [linkAllocatedKg, setLinkAllocatedKg] = useState<string>('1500');

  // Modal for viewing End-to-End Heat/Batch Traceability Tree
  const [traceabilityCoil, setTraceabilityCoil] = useState<SapcoCoilReceipt | null>(null);

  // Load active Manufacturing Orders from localStorage so we can link coils directly to them
  const activeManufacturingOrders = useMemo(() => {
    try {
      const saved = localStorage.getItem('kpims_highway_scenarios_v4');
      if (saved) {
        const parsed = JSON.parse(saved);
        if (Array.isArray(parsed) && parsed.length > 0) return parsed;
      }
    } catch {
      // ignore
    }
    return [
      {
        id: 'SCN-ECU-MAIN',
        orderCode: 'MO-ECU-MAIN-01',
        partCode: 'WIP-ECU-MAIN-BRK',
        partName: 'صفحه براکت اصلی ضدسرقت رایانه موتور',
        orderQty: 1500,
      },
      {
        id: 'SCN-ECU-COMP',
        orderCode: 'MO-ECU-COMP-01',
        partCode: 'WIP-ECU-COMP-BRK',
        partName: 'قطعه مکمل براکت ضدسرقت رایانه موتور',
        orderQty: 1500,
      },
      {
        id: 'SCN-ECU-BRK',
        orderCode: 'MO-ECU-ASY-01',
        partCode: 'SAPCO-ASY-ECU-BRK-01',
        partName: 'مجموعه براکت ضدسرقت رایانه موتور (ECU)',
        orderQty: 1500,
      },
    ];
  }, [linkingCoil, showModal, coilBatchLinks]);

  const loadGrades = async () => {
    try {
      const res = await fetch('/api/material-grades');
      const json = await res.json();
      if (json.success && json.data) {
        setMaterialGradesList(json.data);
      }
    } catch {
      // use defaults
    }
  };

  useEffect(() => {
    loadGrades();
  }, []);

  // Enrich coils with Batch Number, Heat Number, and Linked Production Batches
  const enrichedCoils: SapcoCoilReceipt[] = useMemo(() => {
    const sourceList: SapcoCoilReceipt[] =
      coils.length > 0
        ? coils
        : [
            {
              id: 'COIL-DEF-1',
              receiptNumber: 'SAP-RC-1404-881',
              coilNumber: 'MOB-2025-DC01-409',
              partId: 'RM-1',
              partCode: 'RM-COIL-DC01A-2.0-1140',
              partName: 'رول ورق DC01A ضخامت 2.0 عرض 1140',
              materialGrade: 'DC01A',
              thicknessMm: 2.0,
              widthMm: 1140,
              receivedWeightKg: 18500,
              consumedWeightKg: 7613,
              heatNumber: 'HT-99412-MOB',
              batchNumber: 'BCH-SAP-1404-101',
              receiptDate: '۱۴۰۴/۰۲/۱۸',
              status: 'IN_CUTTING',
            },
            {
              id: 'COIL-DEF-2',
              receiptNumber: 'SAP-RC-1404-884',
              coilNumber: 'MOB-2025-DC04-512',
              partId: 'RM-2',
              partCode: 'RM-COIL-DC04-1.2-1250',
              partName: 'رول ورق کشش عمیق DC04 ضخامت 1.2',
              materialGrade: 'DC04',
              thicknessMm: 1.2,
              widthMm: 1250,
              receivedWeightKg: 24000,
              consumedWeightKg: 8778,
              heatNumber: 'HT-88305-MOB',
              batchNumber: 'BCH-SAP-1404-102',
              receiptDate: '۱۴۰۴/۰۲/۱۹',
              status: 'IN_CUTTING',
            },
            {
              id: 'COIL-DEF-3',
              receiptNumber: 'SAP-RC-1404-890',
              coilNumber: 'FOO-2025-ST37-701',
              partId: 'RM-3',
              partCode: 'RM-COIL-ST37-2.5-1250',
              partName: 'ورق ضخیم ST37 ضخامت 2.5 عرض 1250',
              materialGrade: 'ST37',
              thicknessMm: 2.5,
              widthMm: 1250,
              receivedWeightKg: 32000,
              consumedWeightKg: 11178,
              heatNumber: 'HT-77190-FOOLAD',
              batchNumber: 'BCH-SAP-1404-103',
              receiptDate: '۱۴۰۴/۰۲/۲۰',
              status: 'IN_STOCK',
            },
          ];

    const partsById = new Map(parts.map(p => [p.id, p]));
    const partsByCode = new Map(parts.map(p => [String(p.code || '').trim().toUpperCase(), p]));

    return sourceList.map((c, idx) => {
      const savedMeta =
        coilBatchLinks[c.id] ||
        coilBatchLinks[c.coilNumber] ||
        DEFAULT_HEAT_LINKS[String(idx)];

      const liveCoilPart =
        (c.partId ? partsById.get(c.partId) : undefined) ||
        (c.partCode ? partsByCode.get(String(c.partCode).trim().toUpperCase()) : undefined);

      const rawLinked =
        savedMeta?.linkedProductionBatches ||
        c.linkedProductionBatches ||
        [];

      const syncedLinked = rawLinked.map(b => {
        const liveBatchPart =
          (b.partId ? partsById.get(b.partId) : undefined) ||
          (b.partCode ? partsByCode.get(String(b.partCode).trim().toUpperCase()) : undefined) ||
          (b.moCode === 'MO-ECU-ASY-01' ? partsById.get('PRT-FGD-ECU-BRK') : undefined) ||
          (b.moCode === 'MO-ECU-MAIN-01' ? partsById.get('PRT-WIP-ECU-MAIN') : undefined) ||
          (b.moCode === 'MO-ECU-COMP-01' ? partsById.get('PRT-WIP-ECU-COMP') : undefined);
        return liveBatchPart
          ? {
              ...b,
              partId: liveBatchPart.id,
              partCode: liveBatchPart.code,
              partName: liveBatchPart.name,
            }
          : b;
      });

      return {
        ...c,
        partId: liveCoilPart?.id || c.partId,
        partCode: liveCoilPart?.code || c.partCode,
        partName: liveCoilPart?.name || c.partName,
        heatNumber:
          savedMeta?.heatNumber ||
          c.heatNumber ||
          `HT-${99100 + idx * 117}-MOB`,
        batchNumber:
          savedMeta?.batchNumber ||
          c.batchNumber ||
          `BCH-SAP-1404-${101 + idx}`,
        linkedProductionBatches: syncedLinked,
      };
    });
  }, [coils, coilBatchLinks, parts]);

  const handleAddGrade = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newGradeCode.trim() || !newGradeName.trim()) return;
    try {
      const res = await fetch('/api/material-grades', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          code: newGradeCode.trim(),
          name: newGradeName.trim(),
          standard: newGradeStandard.trim() || 'استاندارد ساپکو',
        }),
      });
      const json = await res.json();
      if (json.success) {
        setMaterialGrade(newGradeCode.trim().toUpperCase());
        setNewGradeCode('');
        setNewGradeName('');
        setNewGradeStandard('');
        setIsGradeModalOpen(false);
        await loadGrades();
      }
    } catch (err) {
      console.error('Error adding grade', err);
    }
  };

  const handleDeleteGrade = async (code: string) => {
    try {
      await fetch(`/api/material-grades/${code}`, { method: 'DELETE' });
      await loadGrades();
    } catch (err) {
      console.error(err);
    }
  };

  if (loading && enrichedCoils.length === 0) {
    return <InventoryModuleSkeleton />;
  }

  const rawParts = parts.filter(p => p.category === 'RAW_MATERIAL');

  const filteredCoils = enrichedCoils.filter(c => {
    if (gradeFilter !== 'ALL' && c.materialGrade !== gradeFilter) return false;
    if (searchTerm.trim()) {
      const q = searchTerm.toLowerCase();
      const matchLinkedBatch = (c.linkedProductionBatches || []).some(
        b =>
          b.batchCode.toLowerCase().includes(q) ||
          b.moCode.toLowerCase().includes(q) ||
          b.partName.toLowerCase().includes(q)
      );
      return (
        c.coilNumber.toLowerCase().includes(q) ||
        c.receiptNumber.toLowerCase().includes(q) ||
        c.partName.toLowerCase().includes(q) ||
        (c.heatNumber && c.heatNumber.toLowerCase().includes(q)) ||
        (c.batchNumber && c.batchNumber.toLowerCase().includes(q)) ||
        matchLinkedBatch
      );
    }
    return true;
  });

  const totalReceivedKg = enrichedCoils.reduce((acc, c) => acc + c.receivedWeightKg, 0);
  const totalConsumedKg = enrichedCoils.reduce((acc, c) => acc + c.consumedWeightKg, 0);
  const remainingKg = totalReceivedKg - totalConsumedKg;
  const totalLinkedBatchesCount = enrichedCoils.reduce(
    (acc, c) => acc + (c.linkedProductionBatches?.length || 0),
    0
  );

  // Sync a linked Coil/Heat/Batch directly into the Dashboard Manufacturing Orders (`kpims_highway_scenarios_v3`)
  const syncCoilHeatToManufacturingOrder = (
    moCode: string,
    coilNumberVal: string,
    heatNumberVal: string,
    coilBatchNumberVal: string,
    productionBatchCodeVal: string
  ) => {
    try {
      const saved = localStorage.getItem('kpims_highway_scenarios_v3');
      if (!saved) return;
      const parsed = JSON.parse(saved);
      if (!Array.isArray(parsed)) return;

      const updated = parsed.map((scn: any) => {
        if (scn.orderCode !== moCode) return scn;
        return {
          ...scn,
          coilNumber: coilNumberVal,
          heatNumber: heatNumberVal,
          sapcoBatchNumber: coilBatchNumberVal,
          productionBatchCode: productionBatchCodeVal,
        };
      });
      localStorage.setItem('kpims_highway_scenarios_v3', JSON.stringify(updated));
    } catch {
      // ignore
    }
  };

  const handleCreateCoil = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!receiptNumber || !coilNumber || !selectedPartId || receivedWeightKg <= 0) {
      setErrorMsg('لطفاً شماره رسید، شماره کویل، شماره ذوب، پارت مرتبط و وزن را وارد کنید.');
      return;
    }

    const finalHeat = heatNumber.trim() || `HT-${Math.floor(10000 + Math.random() * 89999)}-MOB`;
    const finalBatch =
      batchNumber.trim() || `BCH-SAP-1404-${Math.floor(110 + Math.random() * 800)}`;

    setSubmitting(true);
    setErrorMsg(null);
    try {
      const initialBatches: LinkedCoilProductionBatch[] = [];
      if (initialLinkedMoCode) {
        const targetMo = activeManufacturingOrders.find(
          (m: any) => m.orderCode === initialLinkedMoCode
        );
        if (targetMo) {
          const prodBatchCode = `BCH-PRD-${initialLinkedMoCode.replace('MO-', '')}`;
          initialBatches.push({
            batchCode: prodBatchCode,
            moCode: targetMo.orderCode,
            partCode: targetMo.partCode,
            partName: targetMo.partName,
            allocatedKg: Math.min(Number(receivedWeightKg), 5000),
            targetQtyPcs: targetMo.orderQty || 2000,
            linkedAt: 'امروز - ثبت همزمان با رسید',
          });
          syncCoilHeatToManufacturingOrder(
            targetMo.orderCode,
            coilNumber,
            finalHeat,
            finalBatch,
            prodBatchCode
          );
        }
      }

      saveCoilBatchLinks({
        ...coilBatchLinks,
        [coilNumber]: {
          heatNumber: finalHeat,
          batchNumber: finalBatch,
          linkedProductionBatches: initialBatches,
        },
      });

      const res = await fetch('/api/sapco/coils', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          receiptNumber,
          coilNumber,
          batchNumber: finalBatch,
          partId: selectedPartId,
          materialGrade,
          thicknessMm: Number(thicknessMm),
          widthMm: Number(widthMm),
          receivedWeightKg: Number(receivedWeightKg),
          heatNumber: finalHeat,
        }),
      });

      const data = await res.json();
      if (!res.ok || !data.success) {
        throw new Error(data.error || 'خطا در ثبت کلاف ساپکو');
      }

      setShowModal(false);
      setReceiptNumber('');
      setCoilNumber('');
      setHeatNumber('');
      setBatchNumber('');
      setInitialLinkedMoCode('');
      setToastNotice({
        title: `رسید کلاف ${coilNumber} با شماره ذوب ${finalHeat} ثبت شد`,
        detail: `بچ ورودی ${finalBatch} در سیستم ردیابی ثبت گردید${
          initialBatches.length > 0
            ? ` و به دستور تولید ${initialBatches[0].moCode} متصل شد.`
            : '.'
        }`,
      });
      await onRefresh();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'خطا در برقراری ارتباط با سرور');
    } finally {
      setSubmitting(false);
    }
  };

  // Handle Linking an Existing Coil (Heat/Batch) to a Production Order Batch
  const handleSaveProductionBatchLink = (e: React.FormEvent) => {
    e.preventDefault();
    if (!linkingCoil || !selectedMoForLink) return;

    const targetMo = activeManufacturingOrders.find(
      (m: any) => m.orderCode === selectedMoForLink
    );
    if (!targetMo) return;

    const allocKg = Math.max(1, Number(linkAllocatedKg) || 1000);
    const prodBatchCode =
      linkProductionBatchCode.trim() ||
      `BCH-PRD-${targetMo.orderCode.replace('MO-', '')}`;

    const newLink: LinkedCoilProductionBatch = {
      batchCode: prodBatchCode,
      moCode: targetMo.orderCode,
      partCode: targetMo.partCode,
      partName: targetMo.partName,
      allocatedKg: allocKg,
      targetQtyPcs: targetMo.orderQty || 2000,
      linkedAt: 'امروز - ثبت ردیابی ذوب',
    };

    const existingEntry = coilBatchLinks[linkingCoil.id] ||
      coilBatchLinks[linkingCoil.coilNumber] || {
        heatNumber: linkingCoil.heatNumber || 'HT-99412-MOB',
        batchNumber: linkingCoil.batchNumber || 'BCH-SAP-1404-101',
        linkedProductionBatches: linkingCoil.linkedProductionBatches || [],
      };

    const updatedBatches = [
      newLink,
      ...existingEntry.linkedProductionBatches.filter(
        b => b.moCode !== targetMo.orderCode
      ),
    ];

    saveCoilBatchLinks({
      ...coilBatchLinks,
      [linkingCoil.id]: {
        ...existingEntry,
        linkedProductionBatches: updatedBatches,
      },
      [linkingCoil.coilNumber]: {
        ...existingEntry,
        linkedProductionBatches: updatedBatches,
      },
    });

    syncCoilHeatToManufacturingOrder(
      targetMo.orderCode,
      linkingCoil.coilNumber,
      existingEntry.heatNumber,
      existingEntry.batchNumber,
      prodBatchCode
    );

    setToastNotice({
      title: `اتصال شماره ذوب ${existingEntry.heatNumber} به بچ تولید ${prodBatchCode} انجام شد`,
      detail: `کلاف ${linkingCoil.coilNumber} (${formatNumber(allocKg)} کیلوگرم) به دستور ساخت ${targetMo.orderCode} (${targetMo.partName}) متصل گردید.`,
    });
    setLinkingCoil(null);
  };

  const handleExport = () => {
    const headers = [
      'شماره رسید ساپکو',
      'شماره بچ محموله',
      'شماره سریال کویل',
      'شماره ذوب (Heat No)',
      'عنوان ورق',
      'گرید آلیاژ',
      'ضخامت (mm)',
      'عرض (mm)',
      'وزن ورودی (kg)',
      'مصرف شده (kg)',
      'مانده (kg)',
      'بچ‌های تولید متصل (MO)',
      'وضعیت',
    ];
    const rows = filteredCoils.map(c => [
      c.receiptNumber,
      c.batchNumber || '—',
      c.coilNumber,
      c.heatNumber || '—',
      c.partName,
      c.materialGrade,
      c.thicknessMm,
      c.widthMm,
      c.receivedWeightKg,
      c.consumedWeightKg,
      c.receivedWeightKg - c.consumedWeightKg,
      (c.linkedProductionBatches || [])
        .map(b => `${b.batchCode} (${b.moCode})`)
        .join(' | ') || 'بدون اتصال',
      c.status === 'IN_STOCK' ? 'موجود در انبار' : 'در حال برش',
    ]);
    exportToCsv(`ردیابی_شماره_ذوب_و_بچ_کلاف_های_ساپکو_${Date.now()}`, headers, rows);
  };

  const coilColumns: FioriTableColumn<SapcoCoilReceipt>[] = [
    {
      key: 'coilNumber',
      header: 'شماره رسید و سریال کویل',
      nowrap: true,
      sortValue: c => c.coilNumber,
      sortable: true,
      render: coil => (
        <div>
          <button
            type="button"
            onClick={() => traceDocument(coil.coilNumber, 'COILS')}
            className="sap-doc-link fiori-ltr-code font-mono font-bold"
            title="رهگیری سریال کویل در موجودی رول‌ها"
          >
            {coil.coilNumber}
          </button>
          <div className="text-[11px] font-mono text-[var(--fiori-text-secondary)] mt-0.5">
            رسید:{' '}
            <button
              type="button"
              onClick={() => traceDocument(coil.receiptNumber, 'INVENTORY_LEDGER')}
              className="sap-doc-link fiori-ltr-code"
            >
              {coil.receiptNumber}
            </button>
          </div>
        </div>
      ),
    },
    {
      key: 'heatNumber',
      header: 'شماره ذوب و بچ ورود',
      nowrap: true,
      sortValue: c => c.heatNumber || '',
      sortable: true,
      render: coil => (
        <div>
          <FioriObjectStatus
            tone="critical"
            size="sm"
            ltrCode
            label={`ذوب: ${coil.heatNumber || '—'}`}
          />
          <div className="text-[11px] font-mono text-[var(--fiori-text-secondary)] mt-0.5">
            بچ ورود: <span className="fiori-ltr-code">{coil.batchNumber || '—'}</span>
          </div>
        </div>
      ),
    },
    {
      key: 'specs',
      header: 'مشخصات ورق و گرید',
      sortValue: c => c.partName,
      sortable: true,
      render: coil => (
        <div>
          <div className="font-semibold text-[var(--fiori-text-primary)]">{coil.partName}</div>
          <div className="text-[11px] text-[var(--fiori-text-secondary)] mt-0.5 font-mono">
            گرید <span className="fiori-ltr-code">{coil.materialGrade}</span> · ضخامت{' '}
            {toPersianDigits(coil.thicknessMm)} × عرض {toPersianDigits(coil.widthMm)} mm
          </div>
        </div>
      ),
    },
    {
      key: 'weights',
      header: 'وزن دریافتی / مانده',
      nowrap: true,
      isMono: true,
      sortValue: c => Math.max(0, c.receivedWeightKg - c.consumedWeightKg),
      sortable: true,
      render: coil => {
        const rem = Math.max(0, coil.receivedWeightKg - coil.consumedWeightKg);
        const remPercent = Math.round((rem / Math.max(1, coil.receivedWeightKg)) * 100);
        return (
          <div>
            <div className="font-semibold text-[var(--fiori-positive)]">
              مانده: {formatWeightKg(rem)} ({toPersianDigits(remPercent)}٪)
            </div>
            <div className="text-[11px] text-[var(--fiori-text-secondary)] mt-0.5">
              ورودی اولیه: {formatWeightKg(coil.receivedWeightKg)}
            </div>
          </div>
        );
      },
    },
    {
      key: 'linkedBatches',
      header: 'بچ‌های تولید متصل (دستور ساخت)',
      render: coil => {
        const linkedBatches = coil.linkedProductionBatches || [];
        if (linkedBatches.length === 0) {
          return (
            <span className="text-[var(--fiori-text-muted)] text-[11px]">
              هنوز به بچ تولید متصل نشده
            </span>
          );
        }
        return (
          <div className="flex flex-wrap gap-1.5">
            {linkedBatches.map(b => (
              <span
                key={b.batchCode + b.moCode}
                className="inline-flex items-center gap-1 px-2 py-0.5 rounded-[var(--fiori-radius-sm)] bg-[var(--fiori-bg-subtle)] border border-[var(--fiori-border-default)] text-[var(--fiori-text-primary)] text-[11px]"
              >
                <span className="fiori-ltr-code font-mono font-semibold text-[var(--fiori-text-primary)]">
                  {b.batchCode}
                </span>
                <span className="text-[var(--fiori-text-muted)]">|</span>
                <button
                  type="button"
                  onClick={() => traceDocument(b.moCode, 'WIP_TRACEABILITY')}
                  className="sap-doc-link fiori-ltr-code font-mono font-semibold"
                  title="رهگیری دستور ساخت در جریان تولید (WIP)"
                >
                  {b.moCode}
                </button>
                <span className="text-[var(--fiori-text-secondary)]">({b.partName})</span>
              </span>
            ))}
          </div>
        );
      },
    },
    {
      key: 'actions',
      header: 'ردیابی و اتصال به تولید',
      align: 'left',
      nowrap: true,
      render: coil => (
        <div className="inline-flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => {
              setLinkingCoil(coil);
              const defaultMo =
                activeManufacturingOrders[0]?.orderCode || 'MO-1404-2001';
              setSelectedMoForLink(defaultMo);
              setLinkProductionBatchCode(
                `BCH-PRD-${defaultMo.replace('MO-', '')}`
              );
              setLinkAllocatedKg('2500');
            }}
            className="sap-btn-emphasized px-2.5 py-1 text-xs cursor-pointer inline-flex items-center gap-1"
          >
            <Link2 className="w-3.5 h-3.5" />
            <span>اتصال به بچ تولید</span>
          </button>

          <button
            type="button"
            onClick={() => setTraceabilityCoil(coil)}
            className="sap-btn-standard px-2.5 py-1 text-xs cursor-pointer inline-flex items-center gap-1"
          >
            <Compass className="w-3.5 h-3.5 text-[var(--fiori-brand)]" />
            <span>شجره‌نامه ذوب</span>
          </button>
        </div>
      ),
    },
  ];

  return (
    <FioriDynamicPage
      embedded={embedded}
      title="رهگیری کلاف‌های ساپکو، شماره ذوب و اتصال به بچ‌های تولید"
      subtitle="ثبت شماره ذوب فولاد مبارکه، شماره بچ ورود کلاف و پیوند مستقیم ماده اولیه با بچ‌های ساخت (MO) در خط تولید"
      status={
        <FioriObjectStatus
          tone="brand"
          size="sm"
          label={`${toPersianDigits(enrichedCoils.length)} کلاف فعال`}
        />
      }
      collapsibleFilters={false}
      headerActions={
        <div className="flex items-center gap-2 flex-wrap">
          <InlinePageGuideButton
            routeContext={{ tab: 'sapco' }}
            label="آموزش ردیابی ذوب و سناریوها"
          />
          <button
            type="button"
            onClick={handleExport}
            className="sap-btn-standard flex items-center gap-1.5 px-3 py-1.5 text-xs cursor-pointer whitespace-nowrap"
          >
            <Download className="w-3.5 h-3.5 text-[var(--fiori-brand)]" />
            <span>خروجی اکسل ردیابی ذوب</span>
          </button>
          <button
            type="button"
            onClick={() => {
              setReceiptNumber(`SAP-RC-1404-${Math.floor(891 + Math.random() * 99)}`);
              setCoilNumber(`MOB-2025-${materialGrade}-${Math.floor(500 + Math.random() * 499)}`);
              setHeatNumber(`HT-${Math.floor(10000 + Math.random() * 89999)}-MOB`);
              setBatchNumber(`BCH-SAP-1404-${Math.floor(105 + Math.random() * 80)}`);
              if (rawParts[0] && !selectedPartId) setSelectedPartId(rawParts[0].id);
              setShowModal(true);
            }}
            className="sap-btn-emphasized flex items-center gap-1.5 px-3.5 py-1.5 text-xs cursor-pointer whitespace-nowrap"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>ثبت رسید کلاف و شماره ذوب</span>
          </button>
        </div>
      }
      kpiStrip={
        <FioriKpiStrip
          columns={4}
          items={[
            {
              id: 'coils-count',
              label: 'کلاف‌های دارای شناسنامه ذوب',
              value: toPersianDigits(enrichedCoils.length),
              unit: 'رول ورق',
              tone: 'brand',
              icon: <Tag className="w-4 h-4" />,
            },
            {
              id: 'total-received',
              label: 'مجموع وزن ورودی ساپکو',
              value: formatWeightKg(totalReceivedKg),
              tone: 'neutral',
              icon: <Scale className="w-4 h-4" />,
            },
            {
              id: 'remaining-kg',
              label: 'مانده خالص در انبار ورق',
              value: formatWeightKg(remainingKg),
              tone: 'positive',
              icon: <CheckCircle2 className="w-4 h-4" />,
            },
            {
              id: 'linked-batches',
              label: 'بچ‌های تولید متصل به شماره ذوب',
              value: toPersianDigits(totalLinkedBatchesCount),
              unit: 'بچ ساخت (MO)',
              tone: 'brand',
              icon: <GitBranch className="w-4 h-4" />,
            },
          ]}
        />
      }
      filterBar={
        <div className="flex flex-col sm:flex-row gap-2.5 items-stretch sm:items-center justify-between">
          <div className="relative w-full sm:w-96">
            <Search className="w-4 h-4 absolute right-3 top-2 text-[var(--fiori-text-secondary)] pointer-events-none" />
            <input
              type="text"
              placeholder="جستجوی شماره ذوب (HT-...)، بچ کلاف، سریال کویل یا دستور تولید (MO)..."
              value={searchTerm}
              onChange={e => setSearchTerm(e.target.value)}
              className="fiori-input w-full pr-9 pl-3 py-1.5"
            />
          </div>

          <div className="flex items-center gap-1.5 overflow-x-auto w-full sm:w-auto pb-0.5 sm:pb-0">
            {['ALL', 'DC04', 'DC01A', 'ST14', 'DX51D', 'ST37'].map(grade => (
              <button
                key={grade}
                type="button"
                onClick={() => setGradeFilter(grade)}
                className={`px-3 py-1 rounded-[var(--fiori-radius-sm)] text-xs font-medium transition-colors cursor-pointer shrink-0 border whitespace-nowrap ${
                  gradeFilter === grade
                    ? 'bg-[var(--fiori-brand)] text-white border-[var(--fiori-brand)]'
                    : 'bg-[var(--fiori-bg-surface)] hover:bg-[var(--fiori-bg-hover)] text-[var(--fiori-text-primary)] border-[var(--fiori-border-default)]'
                }`}
              >
                {grade === 'ALL' ? 'همه گریدها' : `گرید ${grade}`}
              </button>
            ))}
          </div>
        </div>
      }
    >
      {/* Toast Feedback */}
      {toastNotice && (
        <FioriMessageStrip
          tone="success"
          title={toastNotice.title}
          onClose={() => setToastNotice(null)}
        >
          {toastNotice.detail}
        </FioriMessageStrip>
      )}

      {/* Coils & Heat/Batch Traceability Table */}
      <FioriDataTable<SapcoCoilReceipt>
        data={filteredCoils}
        rowKey={c => c.id}
        columns={coilColumns}
        compact
      />

      {/* ==================================================================== */}
      {/* MODAL 1: NEW SAPCO COIL RECEIPT WITH HEAT & BATCH TRACKING           */}
      {/* ==================================================================== */}
      <FioriDialog
        isOpen={showModal}
        onClose={() => setShowModal(false)}
        title="ثبت رسید ورود کلاف ساپکو با شماره ذوب و بچ تولید"
        subtitle="اطلاعات ذوب و بچ کلاف مستقیماً در کاردکس انبار و شناسنامه بچ‌های تولید ثبت می‌شود."
        icon={<Layers className="w-4 h-4" />}
        tone="brand"
        size="lg"
        disableClose={submitting}
        footer={
          <>
            <button
              type="button"
              onClick={() => setShowModal(false)}
              disabled={submitting}
              className="sap-btn-standard px-4 py-1.5 text-xs cursor-pointer disabled:opacity-50"
            >
              انصراف
            </button>
            <button
              type="submit"
              form="sapco-create-coil-form"
              disabled={submitting}
              className="sap-btn-emphasized px-5 py-1.5 text-xs disabled:opacity-50 cursor-pointer"
            >
              {submitting ? 'در حال ثبت...' : 'ثبت رسید کلاف و شناسنامه ذوب'}
            </button>
          </>
        }
      >
        {errorMsg && (
          <FioriMessageStrip tone="error" compact>
            {errorMsg}
          </FioriMessageStrip>
        )}

        <form id="sapco-create-coil-form" onSubmit={handleCreateCoil} className="space-y-3.5 text-xs">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-[var(--fiori-text-primary)] font-semibold mb-1">
                شماره رسید حواله ساپکو <span className="text-[var(--fiori-negative)]">*</span>
              </label>
              <input
                type="text"
                required
                placeholder="مثال: SAP-RC-98520"
                value={receiptNumber}
                onChange={e => setReceiptNumber(e.target.value)}
                className="fiori-input w-full px-3 py-1.5 font-mono fiori-ltr-code"
              />
            </div>
            <div>
              <label className="block text-[var(--fiori-text-primary)] font-semibold mb-1">
                شماره سریال کویل فولاد مبارکه <span className="text-[var(--fiori-negative)]">*</span>
              </label>
              <input
                type="text"
                required
                placeholder="مثال: MOB-2025-DC04-912"
                value={coilNumber}
                onChange={e => setCoilNumber(e.target.value)}
                className="fiori-input w-full px-3 py-1.5 font-mono fiori-ltr-code"
              />
            </div>
          </div>

          {/* Heat Number & Batch Number Row */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 p-3 rounded-[var(--fiori-radius-sm)] bg-[var(--fiori-critical-bg)] border border-[var(--fiori-critical-border)]">
            <div>
              <label className="block text-[var(--fiori-text-primary)] font-semibold mb-1">
                شماره ذوب فولاد (Heat Number) <span className="text-[var(--fiori-negative)]">*</span>
              </label>
              <input
                type="text"
                required
                placeholder="مثال: HT-99412-MOB"
                value={heatNumber}
                onChange={e => setHeatNumber(e.target.value)}
                className="fiori-input w-full px-3 py-1.5 font-mono font-semibold fiori-ltr-code"
              />
            </div>
            <div>
              <label className="block text-[var(--fiori-text-primary)] font-semibold mb-1">
                شماره بچ محموله ورودی (Batch No) <span className="text-[var(--fiori-negative)]">*</span>
              </label>
              <input
                type="text"
                required
                placeholder="مثال: BCH-SAP-1404-105"
                value={batchNumber}
                onChange={e => setBatchNumber(e.target.value)}
                className="fiori-input w-full px-3 py-1.5 font-mono font-semibold fiori-ltr-code"
              />
            </div>
          </div>

          <div>
            <label className="block text-[var(--fiori-text-primary)] font-semibold mb-1">
              ماده اولیه مرتبط در کاتالوگ (متصل به اطلاعات پایه) <span className="text-[var(--fiori-negative)]">*</span>
            </label>
            <SearchableSelect
              value={selectedPartId}
              onChange={val => setSelectedPartId(val)}
              placeholder="-- جستجو و انتخاب ورق / ماده اولیه --"
              searchPlaceholder="جستجو با کد یا عنوان کالا..."
              options={rawParts.map(p => ({
                value: p.id,
                label: p.name,
                sublabel: `${p.code} • ${p.unit || 'کیلوگرم'}`,
                badge: 'ماده اولیه',
              }))}
              required
            />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div>
              <div className="flex items-center justify-between mb-1">
                <label className="text-[var(--fiori-text-primary)] font-semibold">گرید آلیاژ</label>
                <button
                  type="button"
                  onClick={() => setIsGradeModalOpen(true)}
                  className="text-[10px] text-[var(--fiori-brand)] hover:text-[var(--fiori-brand-hover)] font-semibold cursor-pointer"
                >
                  + گرید جدید
                </button>
              </div>
              <select
                value={materialGrade}
                onChange={e => setMaterialGrade(e.target.value)}
                className="fiori-input w-full px-2.5 py-1.5 font-mono font-semibold cursor-pointer"
              >
                {materialGradesList.map(g => (
                  <option key={g.code} value={g.code}>
                    {g.code} — {g.name}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-[var(--fiori-text-primary)] font-semibold mb-1">ضخامت (mm)</label>
              <input
                type="number"
                step="0.05"
                min={0.1}
                value={thicknessMm}
                onChange={e => setThicknessMm(Number(e.target.value))}
                className="fiori-input w-full px-3 py-1.5 font-mono"
              />
            </div>
            <div>
              <label className="block text-[var(--fiori-text-primary)] font-semibold mb-1">عرض کویل (mm)</label>
              <input
                type="number"
                min={100}
                value={widthMm}
                onChange={e => setWidthMm(Number(e.target.value))}
                className="fiori-input w-full px-3 py-1.5 font-mono"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-[var(--fiori-text-primary)] font-semibold mb-1">
                وزن دریافتی کلاف (کیلوگرم) <span className="text-[var(--fiori-negative)]">*</span>
              </label>
              <input
                type="number"
                required
                min={100}
                value={receivedWeightKg}
                onChange={e => setReceivedWeightKg(Number(e.target.value))}
                className="fiori-input w-full px-3 py-1.5 font-mono font-semibold"
              />
            </div>
            <div>
              <label className="block text-[var(--fiori-text-primary)] font-semibold mb-1">
                اتصال مستقیم به دستور تولید فعال (اختیاری):
              </label>
              <select
                value={initialLinkedMoCode}
                onChange={e => setInitialLinkedMoCode(e.target.value)}
                className="fiori-input w-full px-3 py-1.5 cursor-pointer"
              >
                <option value="">-- بدون تخصیص اولیه (مانده آزاد در انبار) --</option>
                {activeManufacturingOrders.map((mo: any) => (
                  <option key={mo.orderCode} value={mo.orderCode}>
                    {mo.orderCode} — {mo.partName} ({formatNumber(mo.orderQty)} عدد)
                  </option>
                ))}
              </select>
            </div>
          </div>
        </form>
      </FioriDialog>

      {/* ==================================================================== */}
      {/* MODAL 2: LINK COIL HEAT NUMBER DIRECTLY TO A PRODUCTION BATCH (MO)   */}
      {/* ==================================================================== */}
      <FioriDialog
        isOpen={Boolean(linkingCoil)}
        onClose={() => setLinkingCoil(null)}
        title="اتصال شماره ذوب کلاف به بچ تولید"
        subtitle={
          linkingCoil ? (
            <>
              کلاف <span className="fiori-ltr-code font-mono">{linkingCoil.coilNumber}</span> · شماره ذوب:{' '}
              <strong className="fiori-ltr-code font-mono text-[var(--fiori-text-primary)]">
                {linkingCoil.heatNumber}
              </strong>
            </>
          ) : undefined
        }
        icon={<Link2 className="w-4 h-4" />}
        tone="brand"
        size="sm"
        footer={
          <>
            <button
              type="button"
              onClick={() => setLinkingCoil(null)}
              className="sap-btn-standard px-3.5 py-1.5 text-xs cursor-pointer"
            >
              انصراف
            </button>
            <button
              type="submit"
              form="sapco-link-batch-form"
              className="sap-btn-emphasized px-4 py-1.5 text-xs cursor-pointer"
            >
              ثبت اتصال ذوب به بچ تولید
            </button>
          </>
        }
      >
        {linkingCoil && (
          <form id="sapco-link-batch-form" onSubmit={handleSaveProductionBatchLink} className="space-y-3.5 text-xs">
            <div>
              <label className="block font-semibold text-[var(--fiori-text-primary)] mb-1">
                انتخاب دستور تولید (MO) در جریان کارگاه:
              </label>
              <select
                value={selectedMoForLink}
                onChange={e => {
                  const moCode = e.target.value;
                  setSelectedMoForLink(moCode);
                  setLinkProductionBatchCode(`BCH-PRD-${moCode.replace('MO-', '')}`);
                }}
                className="fiori-input w-full px-3 py-1.5 font-semibold cursor-pointer"
              >
                {activeManufacturingOrders.map((mo: any) => (
                  <option key={mo.orderCode} value={mo.orderCode}>
                    {mo.orderCode} — {mo.partName} ({formatNumber(mo.orderQty)} عدد)
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block font-semibold text-[var(--fiori-text-primary)] mb-1">
                شماره بچ تولیدی اختصاص‌یافته:
              </label>
              <input
                type="text"
                required
                value={linkProductionBatchCode}
                onChange={e => setLinkProductionBatchCode(e.target.value)}
                className="fiori-input w-full px-3 py-1.5 font-mono font-semibold fiori-ltr-code"
              />
            </div>

            <div>
              <label className="block font-semibold text-[var(--fiori-text-primary)] mb-1">
                وزن ورق تخصیص‌یافته از این ذوب به بچ تولید (کیلوگرم):
              </label>
              <input
                type="number"
                min={1}
                max={Math.max(1, linkingCoil.receivedWeightKg - linkingCoil.consumedWeightKg)}
                required
                value={linkAllocatedKg}
                onChange={e => setLinkAllocatedKg(e.target.value)}
                className="fiori-input w-full px-3 py-1.5 font-mono font-semibold"
              />
            </div>
          </form>
        )}
      </FioriDialog>

      {/* ==================================================================== */}
      {/* MODAL 3: END-TO-END HEAT & BATCH TRACEABILITY TREE                   */}
      {/* ==================================================================== */}
      <FioriDialog
        isOpen={Boolean(traceabilityCoil)}
        onClose={() => setTraceabilityCoil(null)}
        title={traceabilityCoil ? `شجره‌نامه ردیابی شماره ذوب ${traceabilityCoil.heatNumber}` : 'شجره‌نامه ردیابی'}
        subtitle="ردیابی کامل از رسید ساپکو تا بچ‌های ساخت محصول نهایی"
        icon={<Compass className="w-4 h-4" />}
        tone="brand"
        size="lg"
        footer={
          <button
            type="button"
            onClick={() => setTraceabilityCoil(null)}
            className="sap-btn-emphasized px-4 py-1.5 text-xs cursor-pointer"
          >
            بستن شجره‌نامه
          </button>
        }
      >
        {traceabilityCoil && (
          <div className="space-y-3.5 text-xs">
            {/* Step 1: Raw Coil & Heat Certificate */}
            <div className="p-3.5 rounded-[var(--fiori-radius-sm)] bg-[var(--fiori-bg-subtle)] border border-[var(--fiori-border-default)] space-y-2">
              <div className="font-semibold text-[var(--fiori-text-primary)]">
                ۱. شناسنامه ورود کلاف و آنالیز ذوب (فولاد مبارکه / ساپکو)
              </div>
              <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 text-[11px]">
                <div>
                  <span className="text-[var(--fiori-text-secondary)]">شماره ذوب (Heat No): </span>
                  <strong className="fiori-ltr-code font-mono text-[var(--fiori-critical)]">
                    {traceabilityCoil.heatNumber}
                  </strong>
                </div>
                <div>
                  <span className="text-[var(--fiori-text-secondary)]">شماره بچ ورود: </span>
                  <strong className="fiori-ltr-code font-mono text-[var(--fiori-text-primary)]">
                    {traceabilityCoil.batchNumber}
                  </strong>
                </div>
                <div>
                  <span className="text-[var(--fiori-text-secondary)]">سریال کلاف: </span>
                  <button
                    type="button"
                    onClick={() => {
                      const cNum = traceabilityCoil.coilNumber;
                      setTraceabilityCoil(null);
                      traceDocument(cNum, 'COILS');
                    }}
                    className="sap-doc-link fiori-ltr-code font-mono font-bold"
                  >
                    {traceabilityCoil.coilNumber}
                  </button>
                </div>
                <div>
                  <span className="text-[var(--fiori-text-secondary)]">شماره رسید ساپکو: </span>
                  <button
                    type="button"
                    onClick={() => {
                      const rNum = traceabilityCoil.receiptNumber;
                      setTraceabilityCoil(null);
                      traceDocument(rNum, 'INVENTORY_LEDGER');
                    }}
                    className="sap-doc-link fiori-ltr-code font-mono font-bold"
                  >
                    {traceabilityCoil.receiptNumber}
                  </button>
                </div>
                <div>
                  <span className="text-[var(--fiori-text-secondary)]">گرید و ابعاد: </span>
                  <strong className="fiori-ltr-code font-mono text-[var(--fiori-text-primary)]">
                    {traceabilityCoil.materialGrade} ({traceabilityCoil.thicknessMm}×
                    {traceabilityCoil.widthMm})
                  </strong>
                </div>
                <div>
                  <span className="text-[var(--fiori-text-secondary)]">وزن کل کلاف: </span>
                  <strong className="font-mono text-[var(--fiori-text-primary)]">
                    {formatWeightKg(traceabilityCoil.receivedWeightKg)}
                  </strong>
                </div>
              </div>
            </div>

            {/* Step 2: Linked Production Batches */}
            <div className="border border-[var(--fiori-border-default)] rounded-[var(--fiori-radius-sm)] overflow-hidden">
              <div className="bg-[var(--fiori-bg-subtle)] px-3.5 py-2 border-b border-[var(--fiori-border-default)] font-semibold text-[var(--fiori-text-primary)] flex items-center gap-1.5">
                <FileCheck2 className="w-4 h-4 text-[var(--fiori-positive)]" />
                <span>۲. بچ‌های تولید و قطعات ساخته‌شده از این شماره ذوب:</span>
              </div>
              <div className="divide-y divide-[var(--fiori-border-subtle)]">
                {(traceabilityCoil.linkedProductionBatches || []).length === 0 ? (
                  <div className="p-4 text-center text-[var(--fiori-text-secondary)]">
                    هیچ بچ تولیدی به این شماره ذوب متصل نشده است.
                  </div>
                ) : (
                  (traceabilityCoil.linkedProductionBatches || []).map(batch => (
                    <div
                      key={batch.batchCode + batch.moCode}
                      className="p-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2"
                    >
                      <div>
                        <div className="flex items-center gap-2 flex-wrap">
                          <span className="px-2 py-0.5 rounded-[var(--fiori-radius-sm)] bg-[var(--fiori-brand)] text-white font-mono font-semibold text-[11px] fiori-ltr-code">
                            {batch.batchCode}
                          </span>
                          <button
                            type="button"
                            onClick={() => {
                              setTraceabilityCoil(null);
                              traceDocument(batch.moCode, 'WIP_TRACEABILITY');
                            }}
                            className="sap-doc-link fiori-ltr-code font-mono font-bold"
                          >
                            {batch.moCode}
                          </button>
                          <span className="font-semibold text-[var(--fiori-text-primary)]">{batch.partName}</span>
                        </div>
                        <div className="text-[11px] text-[var(--fiori-text-secondary)] mt-1 font-mono">
                          کد فنی محصول:{' '}
                          <button
                            type="button"
                            onClick={() => {
                              setTraceabilityCoil(null);
                              traceDocument(batch.partCode, 'INVENTORY_LEDGER');
                            }}
                            className="sap-doc-link fiori-ltr-code"
                          >
                            {batch.partCode}
                          </button>{' '}
                          · تاریخ تخصیص: {batch.linkedAt}
                        </div>
                      </div>
                      <div className="text-left font-mono">
                        <div className="font-semibold text-[var(--fiori-text-primary)]">
                          ورق مصرفی: {formatNumber(batch.allocatedKg)} ک.گ
                        </div>
                        <div className="text-[11px] text-[var(--fiori-positive)]">
                          تیراژ هدف: {formatNumber(batch.targetQtyPcs)} عدد
                        </div>
                      </div>
                    </div>
                  ))
                )}
              </div>
            </div>
          </div>
        )}
      </FioriDialog>

      {/* Dynamic Steel Grades Management Modal */}
      <FioriDialog
        isOpen={isGradeModalOpen}
        onClose={() => setIsGradeModalOpen(false)}
        title="مدیریت گریدهای آلیاژ فولاد ساپکو"
        icon={<Settings className="w-4 h-4" />}
        tone="brand"
        size="sm"
        footer={
          <>
            <button
              type="button"
              onClick={() => setIsGradeModalOpen(false)}
              className="sap-btn-standard px-3 py-1.5 text-xs cursor-pointer"
            >
              بستن
            </button>
            <button
              type="submit"
              form="sapco-add-grade-form"
              className="sap-btn-emphasized px-4 py-1.5 text-xs cursor-pointer"
            >
              + ذخیره گرید
            </button>
          </>
        }
      >
        <div className="space-y-3 text-xs">
          <div className="space-y-1.5 max-h-48 overflow-y-auto divide-y divide-[var(--fiori-border-subtle)]">
            {materialGradesList.map(g => (
              <div key={g.code} className="flex items-center justify-between py-2 px-1 text-xs">
                <div>
                  <span className="fiori-ltr-code font-semibold text-[var(--fiori-text-primary)] font-mono">{g.code}</span>
                  <span className="text-[var(--fiori-text-secondary)] mr-2 text-[11px]">{g.name}</span>
                </div>
                <button
                  type="button"
                  onClick={() => handleDeleteGrade(g.code)}
                  className="text-[var(--fiori-negative)] hover:bg-[var(--fiori-negative-bg)] p-1 rounded-[var(--fiori-radius-sm)] cursor-pointer"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              </div>
            ))}
          </div>

          <form id="sapco-add-grade-form" onSubmit={handleAddGrade} className="pt-3 border-t border-[var(--fiori-border-subtle)] space-y-2.5 text-xs">
            <div className="grid grid-cols-2 gap-2">
              <div>
                <label className="text-[10px] text-[var(--fiori-text-secondary)] block mb-0.5">کد گرید *</label>
                <input
                  type="text"
                  required
                  placeholder="مثال: CR240"
                  value={newGradeCode}
                  onChange={e => setNewGradeCode(e.target.value)}
                  className="fiori-input w-full px-2.5 py-1.5 font-mono text-xs uppercase"
                />
              </div>
              <div>
                <label className="text-[10px] text-[var(--fiori-text-secondary)] block mb-0.5">استاندارد مرجع</label>
                <input
                  type="text"
                  placeholder="DIN 1623"
                  value={newGradeStandard}
                  onChange={e => setNewGradeStandard(e.target.value)}
                  className="fiori-input w-full px-2.5 py-1.5 text-xs"
                />
              </div>
            </div>
            <div>
              <label className="text-[10px] text-[var(--fiori-text-secondary)] block mb-0.5">عنوان فارسی *</label>
              <input
                type="text"
                required
                placeholder="مثال: ورق استحکام بالا"
                value={newGradeName}
                onChange={e => setNewGradeName(e.target.value)}
                className="fiori-input w-full px-2.5 py-1.5 text-xs"
              />
            </div>
          </form>
        </div>
      </FioriDialog>
    </FioriDynamicPage>
  );
};
