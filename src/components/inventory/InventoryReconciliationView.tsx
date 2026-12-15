import React, { useState, useEffect, useCallback, useMemo } from 'react';
import {
  CheckCircle2,
  AlertTriangle,
  AlertCircle,
  RefreshCw,
  Scale,
  Search,
  Download,
  Layers,
  FileText,
  ShieldCheck,
  GitBranch,
  ArrowLeftRight,
  Wrench,
  Factory,
  ExternalLink,
  Plus,
  ClipboardCheck,
} from 'lucide-react';
import {
  DetailedStockBalance,
  InventoryDocument,
  Part,
  PhysicalCoil,
  WarehouseDefinition,
} from '../../types/inventory';
import { ManufacturingOrder } from '../../types/productionWip';
import { formatNumber, formatWeightKg, toPersianDigits, formatDateTime } from '../../utils/formatters';
import { MATERIAL_FAMILY_LABELS_FA, MaterialFamily } from '../../utils/materialClassification';
import {
  FioriDynamicPage,
  FioriToolbar,
  FioriDataTable,
  FioriTableColumn,
  FioriObjectStatus,
  FioriMessageStrip,
  FioriIconTabBar,
} from '../fiori/ui';
import { EmptyState } from '../common/EmptyState';
import { SearchableSelect } from '../common/SearchableSelect';
import { ClearFiltersButton } from '../common/ClearFiltersButton';
import { useErpRouter } from '../../context/RouterContext';
import { invalidateErpCacheTags } from '../../utils/erpDataCacheTags';

interface ReconciliationDiscrepancy {
  id: string;
  category: string;
  severity: 'ERROR' | 'WARNING' | 'INFO';
  entityCode: string;
  entityName: string;
  warehouseId?: string;
  expectedValue: number;
  actualValue: number;
  variance: number;
  unit: string;
  messageFa: string;
}

interface ReconciliationCheckResult {
  key: string;
  titleFa: string;
  status: 'PASS' | 'WARNING' | 'FAIL';
  checkedCount: number;
  issueCount: number;
  detailFa: string;
}

interface ContractStockSummaryRow {
  contractId: string;
  contractNumber: string;
  title: string;
  customerName: string;
  ownership: string;
  openingBalanceKg: number;
  totalReceivedKg: number;
  totalConsumedKg: number;
  ledgerClosingBalanceKg: number;
  warehouseStockKg: number;
  availableStockKg: number;
  reservedStockKg: number;
  qualityHoldStockKg: number;
  activeCoilsCount: number;
  activeCoilsRemainingKg: number;
  varianceKg: number;
  status: 'BALANCED' | 'VARIANCE';
}

interface ReconciliationReport {
  generatedAt: string;
  source: 'POSTGRESQL' | 'IN_MEMORY_LEDGER';
  overallStatus: 'BALANCED' | 'WARNINGS' | 'DISCREPANCY';
  summary: {
    totalStockRows: number;
    totalPhysicalKg: number;
    totalUnrestrictedKg: number;
    totalAvailableKg: number;
    totalReservedKg: number;
    totalQualityInspectionKg: number;
    totalBlockedKg: number;
    totalQualityHoldKg: number;
    totalPhysicalCoils: number;
    activeCoilsRemainingKg: number;
    activeContractsCount: number;
    activeReservationsCount: number;
    errorCount: number;
    warningCount: number;
    byMaterialFamily: Record<
      MaterialFamily,
      {
        rowCount: number;
        physicalQty: number;
        availableQty: number;
        reservedQty: number;
        qualityHoldQty: number;
        physicalKg: number;
        availableKg: number;
      }
    >;
  };
  checks: ReconciliationCheckResult[];
  discrepancies: ReconciliationDiscrepancy[];
  contractSummaries: ContractStockSummaryRow[];
}

interface DocumentFlowNode {
  stage: string;
  stageLabel: string;
  movementType?: string;
  docNumber: string;
  referenceNumber?: string;
  reversalOfDocNumber?: string;
  title: string;
  status: string;
  date: string;
  dateFa: string;
}

interface CoilGenealogyResult {
  coil: PhysicalCoil;
  lifecycleStatus: string;
  metrics: {
    originalWeightKg: number;
    remainingWeightKg: number;
    totalIssuedKg: number;
    totalReturnedKg: number;
    totalConsumedKg: number;
    totalVarianceKg: number;
    outstandingAtProductionKg: number;
    utilizationPercent: number;
  };
  records: any[];
  allocations: any[];
  relatedDocuments: Array<{
    id: string;
    documentNumber: string;
    documentType: string;
    documentDate: string;
    referenceNumber?: string;
  }>;
}

type ReconciliationTabKey = 'CYCLE_COUNT' | 'MO_VS_STOCK' | 'FOUR_WAY_AUDIT' | 'TRACEABILITY';

interface InventoryReconciliationViewProps {
  parts: Part[];
  warehouses: WarehouseDefinition[];
  balances: DetailedStockBalance[];
  coils: PhysicalCoil[];
  documents?: InventoryDocument[];
  currentUser: {
    uid: string;
    displayName: string;
    role: string;
  };
  onRefresh: () => Promise<void>;
}

const MATERIAL_FAMILIES_ORDER: MaterialFamily[] = [
  'SHEET_METAL',
  'FASTENER',
  'RUBBER',
  'WIP',
  'FINISHED_GOOD',
];

function isReceiptDocument(doc: InventoryDocument): boolean {
  return (
    doc.postingStatus === 'POSTED' &&
    doc.documentStatus !== 'CANCELLED' &&
    (doc.documentType === 'RECEIPT_FINISHED_GOODS' ||
      doc.documentType === 'RECEIPT_RAW_MATERIAL' ||
      (doc.documentType as string) === 'RECEIPT')
  );
}

export const InventoryReconciliationView: React.FC<InventoryReconciliationViewProps> = ({
  parts,
  warehouses,
  balances,
  coils,
  documents: documentsProp,
  currentUser,
  onRefresh,
}) => {
  const router = useErpRouter();
  const [activeTab, setActiveTab] = useState<ReconciliationTabKey>('CYCLE_COUNT');

  // Ledger reconciliation report state
  const [report, setReport] = useState<ReconciliationReport | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  // MO vs Warehouse reconciliation state
  const [orders, setOrders] = useState<ManufacturingOrder[]>([]);
  const [fetchedDocs, setFetchedDocs] = useState<InventoryDocument[]>([]);
  const [moLoading, setMoLoading] = useState<boolean>(false);
  const [moSearch, setMoSearch] = useState<string>('');
  const [moOnlyIssues, setMoOnlyIssues] = useState<boolean>(false);

  // Cycle-count interactive table state
  const [selectedWarehouseFilter, setSelectedWarehouseFilter] = useState<string>('ALL');
  const [countSearch, setCountSearch] = useState<string>('');
  const [showOnlyEditedVariance, setShowOnlyEditedVariance] = useState<boolean>(false);
  const [rowCounts, setRowCounts] = useState<Record<string, string>>({});
  const [rowReasons, setRowReasons] = useState<Record<string, string>>({});
  const [submittingRowId, setSubmittingRowId] = useState<string | null>(null);
  const [countFeedback, setCountFeedback] = useState<{
    type: 'success' | 'error';
    message: string;
  } | null>(null);

  // Zero-balance / new item count form state
  const [showNewItemForm, setShowNewItemForm] = useState<boolean>(false);
  const [newItemWarehouseId, setNewItemWarehouseId] = useState<string>(warehouses[0]?.id || 'WH-WIP-WELD');
  const [newItemPartId, setNewItemPartId] = useState<string>('');
  const [newItemQty, setNewItemQty] = useState<string>('');
  const [newItemReason, setNewItemReason] = useState<string>('شمارش فیزیکی و ثبت موجودی اولیه در انبار');
  const [newItemRef, setNewItemRef] = useState<string>('');
  const [submittingNewItem, setSubmittingNewItem] = useState<boolean>(false);

  // Traceability lookup state
  const [traceQuery, setTraceQuery] = useState<string>('');
  const [traceLoading, setTraceLoading] = useState<boolean>(false);
  const [traceError, setTraceError] = useState<string | null>(null);
  const [traceNodes, setTraceNodes] = useState<DocumentFlowNode[] | null>(null);
  const [selectedCoilForGenealogy, setSelectedCoilForGenealogy] = useState<string>('');
  const [coilGenealogy, setCoilGenealogy] = useState<CoilGenealogyResult | null>(null);
  const [repairingDuplicates, setRepairingDuplicates] = useState<boolean>(false);
  const [repairResult, setRepairResult] = useState<{ type: 'success' | 'error'; message: string } | null>(null);

  const effectiveDocs = documentsProp && documentsProp.length > 0 ? documentsProp : fetchedDocs;

  const loadReconciliation = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const res = await fetch('/api/inventory/reconciliation', {
        cache: 'no-store',
        headers: { 'x-kpims-nocache': '1' },
      });
      const json = await res.json();
      if (!res.ok || !json.success) {
        throw new Error(json.error || 'خطا در دریافت گزارش تطبیق انبار');
      }
      setReport(json.data);
    } catch (err: any) {
      setLoadError(err.message || 'خطا در ارتباط با سرور');
    } finally {
      setLoading(false);
    }
  }, []);

  const loadProductionComparison = useCallback(async () => {
    setMoLoading(true);
    try {
      const noCacheInit: RequestInit = {
        cache: 'no-store',
        headers: { 'x-kpims-nocache': '1' },
      };
      const reqs: Promise<Response>[] = [fetch('/api/wip/orders', noCacheInit)];
      if (!documentsProp || documentsProp.length === 0) {
        reqs.push(fetch('/api/inventory/documents', noCacheInit));
      }
      const [ordersRes, docsRes] = await Promise.all(reqs);
      if (ordersRes?.ok) {
        const ordersJson = await ordersRes.json();
        if (ordersJson?.success && Array.isArray(ordersJson.data)) {
          setOrders(ordersJson.data);
        }
      }
      if (docsRes?.ok) {
        const docsJson = await docsRes.json();
        if (docsJson?.success && Array.isArray(docsJson.data)) {
          setFetchedDocs(docsJson.data);
        }
      }
    } catch {
      // Non-fatal fallback: keep existing list
    } finally {
      setMoLoading(false);
    }
  }, [documentsProp]);

  useEffect(() => {
    loadReconciliation();
    loadProductionComparison();
  }, [loadReconciliation, loadProductionComparison]);

  // Filtered balances for interactive cycle-count table
  const filteredBalances = useMemo(() => {
    const q = countSearch.trim().toLowerCase();
    return balances.filter(b => {
      if (selectedWarehouseFilter !== 'ALL' && b.warehouseId !== selectedWarehouseFilter) {
        return false;
      }
      if (q) {
        const hay = `${b.partCode} ${b.partName} ${b.lotNumber || ''} ${b.locationCode || ''} ${b.contractNumber || ''} ${b.warehouseName || ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      if (showOnlyEditedVariance) {
        const raw = rowCounts[b.id];
        if (raw === undefined || raw.trim() === '') return false;
        const parsed = Number(raw);
        if (!Number.isFinite(parsed) || Math.abs(parsed - Number(b.physicalQty || 0)) <= 1e-6) {
          return false;
        }
      }
      return true;
    });
  }, [balances, selectedWarehouseFilter, countSearch, showOnlyEditedVariance, rowCounts]);

  const warehouseCountsSummary = useMemo(() => {
    const map = new Map<string, number>();
    for (const b of balances) {
      map.set(b.warehouseId, (map.get(b.warehouseId) || 0) + 1);
    }
    return map;
  }, [balances]);

  const postCycleCountAdjustment = async (payload: {
    rowKey: string;
    balanceId?: string;
    partId: string;
    partCode?: string;
    warehouseId: string;
    locationCode?: string;
    lotNumber?: string;
    physicalCoilId?: string;
    qualityStatus?: any;
    ownership?: any;
    contractId?: string;
    contractNumber?: string;
    countedQty: number;
    reason: string;
    referenceNumber?: string;
  }) => {
    const idempotencyKey = `CYCLE-${payload.partId}-${payload.warehouseId}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    const res = await fetch('/api/inventory/reconciliation/count', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Idempotency-Key': idempotencyKey,
      },
      body: JSON.stringify({
        balanceId: payload.balanceId,
        partId: payload.partId,
        partCode: payload.partCode,
        warehouseId: payload.warehouseId,
        locationCode: payload.locationCode,
        lotNumber: payload.lotNumber,
        physicalCoilId: payload.physicalCoilId,
        qualityStatus: payload.qualityStatus,
        ownership: payload.ownership,
        contractId: payload.contractId,
        contractNumber: payload.contractNumber,
        countedQty: payload.countedQty,
        reason: payload.reason,
        referenceNumber: payload.referenceNumber,
        idempotencyKey,
        user: {
          uid: currentUser.uid,
          displayName: currentUser.displayName,
        },
      }),
    });
    const json = await res.json();
    if (!res.ok || !json.success) {
      throw new Error(json.error || 'خطا در ثبت صورتجلسه انبارگردانی');
    }
    return json;
  };

  const handleSubmitRowCount = async (bal: DetailedStockBalance) => {
    setCountFeedback(null);
    const rawStr = rowCounts[bal.id];
    const parsedQty = rawStr !== undefined && rawStr.trim() !== '' ? Number(rawStr) : NaN;
    if (!Number.isFinite(parsedQty) || parsedQty < 0) {
      setCountFeedback({
        type: 'error',
        message: `برای کالای «${bal.partCode}»، عدد شمارش فیزیکی معتبر (نامنفی) را وارد کنید.`,
      });
      return;
    }

    const protectedFloor = Math.round(
      (Number(bal.reservedQty || 0) + Number(bal.qualityInspectionQty || 0) + Number(bal.blockedQty || 0)) * 1000
    ) / 1000;
    if (parsedQty + 0.01 < protectedFloor) {
      setCountFeedback({
        type: 'error',
        message: `مقدار شمارش (${formatNumber(parsedQty)}) برای «${bal.partCode}» نمی‌تواند کمتر از مجموع رزرو و قرنطینه کیفی (${formatNumber(protectedFloor)}) باشد.`,
      });
      return;
    }

    const reason = (rowReasons[bal.id] || '').trim() || 'انبارگردانی و تطبیق موجودی فیزیکی سالن/انبار';
    setSubmittingRowId(bal.id);
    try {
      const json = await postCycleCountAdjustment({
        rowKey: bal.id,
        balanceId: bal.id,
        partId: bal.partId,
        partCode: bal.partCode,
        warehouseId: bal.warehouseId,
        locationCode: bal.locationCode,
        lotNumber: bal.lotNumber,
        physicalCoilId: bal.physicalCoilId,
        qualityStatus: bal.qualityStatus,
        ownership: bal.ownership,
        contractId: bal.contractId,
        contractNumber: bal.contractNumber,
        countedQty: parsedQty,
        reason,
      });

      setCountFeedback({
        type: 'success',
        message:
          json.message ||
          `موجودی «${bal.partName}» با موفقیت اصلاح و سند تعدیل در کاردکس ثبت شد.`,
      });
      setRowCounts(prev => {
        const next = { ...prev };
        delete next[bal.id];
        return next;
      });
      setRowReasons(prev => {
        const next = { ...prev };
        delete next[bal.id];
        return next;
      });
      (window as unknown as { __kpimsClearApiCache?: () => void }).__kpimsClearApiCache?.();
      invalidateErpCacheTags(['summary', 'transactions', 'coils', 'plans']);
      await Promise.all([onRefresh(), loadReconciliation(), loadProductionComparison()]);
    } catch (err: any) {
      setCountFeedback({ type: 'error', message: err?.message || 'خطا در ثبت تعدیل' });
    } finally {
      setSubmittingRowId(null);
    }
  };

  const handleSubmitNewItemCount = async (e: React.FormEvent) => {
    e.preventDefault();
    setCountFeedback(null);
    if (!newItemPartId) {
      setCountFeedback({ type: 'error', message: 'لطفاً یک کالا را انتخاب کنید.' });
      return;
    }
    const parsed = Number(newItemQty);
    if (!Number.isFinite(parsed) || parsed < 0) {
      setCountFeedback({ type: 'error', message: 'مقدار شمارش باید عددی نامنفی باشد.' });
      return;
    }
    if (newItemReason.trim().length < 3) {
      setCountFeedback({ type: 'error', message: 'شرح یا علت شمارش (حداقل ۳ کاراکتر) الزامی است.' });
      return;
    }

    setSubmittingNewItem(true);
    try {
      const json = await postCycleCountAdjustment({
        rowKey: `NEW-${newItemPartId}-${newItemWarehouseId}`,
        partId: newItemPartId,
        warehouseId: newItemWarehouseId,
        countedQty: parsed,
        reason: newItemReason.trim(),
        referenceNumber: newItemRef.trim() || undefined,
      });
      setCountFeedback({
        type: 'success',
        message: json.message || 'موجودی کالا در انبار منتخب با موفقیت ثبت شد.',
      });
      setNewItemQty('');
      setNewItemRef('');
      setShowNewItemForm(false);
      (window as unknown as { __kpimsClearApiCache?: () => void }).__kpimsClearApiCache?.();
      invalidateErpCacheTags(['summary', 'transactions', 'coils', 'plans']);
      await Promise.all([onRefresh(), loadReconciliation(), loadProductionComparison()]);
    } catch (err: any) {
      setCountFeedback({ type: 'error', message: err?.message || 'خطا در ثبت موجودی جدید' });
    } finally {
      setSubmittingNewItem(false);
    }
  };

  // Production MO vs Warehouse Receipt rows
  type MoComparisonRow = {
    moId: string;
    moNumber: string;
    partId: string;
    partCode: string;
    partName: string;
    status: string;
    targetQty: number;
    lineGoodQty: number;
    openQueueQty: number;
    openOpsCount: number;
    receiptedQty: number;
    receiptDocsCount: number;
    receiptDocNumbers: string[];
    varianceQty: number; // receiptedQty - lineGoodQty
    issueKind: 'BALANCED' | 'DUPLICATE_RECEIPT' | 'MISSING_RECEIPT' | 'OPEN_QUEUE';
  };

  const moComparisonRows: MoComparisonRow[] = useMemo(() => {
    const docsByMo = new Map<string, InventoryDocument[]>();
    for (const d of effectiveDocs) {
      if (!isReceiptDocument(d) || !d.referenceNumber) continue;
      const key = d.referenceNumber.trim();
      const arr = docsByMo.get(key) || [];
      arr.push(d);
      docsByMo.set(key, arr);
    }

    const q = moSearch.trim().toLowerCase();

    return orders
      .map(mo => {
        const sortedOps = [...(mo.operations || [])].sort((a, b) => a.stepNumber - b.stepNumber);
        const finalOp = sortedOps[sortedOps.length - 1];
        const lineGoodQty = Math.max(
          Number(finalOp?.goodOutputQty || 0),
          Number(mo.completedQuantity || 0),
        );
        const openQueueQty = sortedOps.reduce(
          (s, o) =>
            s +
            Number(o.waitingInputQty || 0) +
            Number(o.inProgressQty || 0) +
            Number(o.readyForTransferQty || 0),
          0,
        );
        const openOpsCount = sortedOps.filter(o => o.status !== 'COMPLETED').length;

        const matchingDocs = docsByMo.get(mo.moNumber) || [];
        let receiptedQty = 0;
        const docNumbers: string[] = [];
        for (const doc of matchingDocs) {
          let docMatchedQty = 0;
          for (const ln of doc.lines || []) {
            if (ln.partId === mo.partId || ln.partCode === mo.partCode) {
              docMatchedQty += Number(ln.quantity || 0);
            }
          }
          if (docMatchedQty > 0) {
            receiptedQty += docMatchedQty;
            docNumbers.push(doc.documentNumber);
          }
        }
        receiptedQty = Math.round(receiptedQty * 1000) / 1000;
        const varianceQty = Math.round((receiptedQty - lineGoodQty) * 1000) / 1000;

        let issueKind: MoComparisonRow['issueKind'] = 'BALANCED';
        if (varianceQty > 0.01) {
          issueKind = 'DUPLICATE_RECEIPT';
        } else if (lineGoodQty > 0 && varianceQty < -0.01) {
          issueKind = 'MISSING_RECEIPT';
        } else if (openQueueQty > 0.01 || (mo.status !== 'CANCELLED' && openOpsCount > 0 && lineGoodQty >= Number(mo.targetQuantity || 0))) {
          issueKind = 'OPEN_QUEUE';
        }

        return {
          moId: mo.id,
          moNumber: mo.moNumber,
          partId: mo.partId,
          partCode: mo.partCode,
          partName: mo.partName,
          status: mo.status,
          targetQty: Number(mo.targetQuantity || 0),
          lineGoodQty,
          openQueueQty,
          openOpsCount,
          receiptedQty,
          receiptDocsCount: docNumbers.length,
          receiptDocNumbers: docNumbers,
          varianceQty,
          issueKind,
        };
      })
      .filter(row => {
        if (q) {
          const hay = `${row.moNumber} ${row.partCode} ${row.partName} ${row.receiptDocNumbers.join(' ')}`.toLowerCase();
          if (!hay.includes(q)) return false;
        }
        if (moOnlyIssues && row.issueKind === 'BALANCED') return false;
        return true;
      });
  }, [orders, effectiveDocs, moSearch, moOnlyIssues]);

  const moIssueCount = useMemo(
    () => moComparisonRows.filter(r => r.issueKind !== 'BALANCED').length,
    [moComparisonRows],
  );

  const handleRunDocumentTrace = async (e: React.FormEvent) => {
    e.preventDefault();
    setTraceLoading(true);
    setTraceError(null);
    setCoilGenealogy(null);
    try {
      const qs = traceQuery.trim() ? `?q=${encodeURIComponent(traceQuery.trim())}` : '';
      const res = await fetch(`/api/traceability/document-flow${qs}`);
      const json = await res.json();
      if (!res.ok || !json.success) {
        throw new Error(json.error || 'خطا در بازیابی جریان اسناد');
      }
      setTraceNodes(json.nodes || []);
    } catch (err: any) {
      setTraceError(err.message || 'خطا در بازیابی ردیابی اسناد');
    } finally {
      setTraceLoading(false);
    }
  };

  const handleLoadCoilGenealogy = async (coilId: string) => {
    setSelectedCoilForGenealogy(coilId);
    if (!coilId) {
      setCoilGenealogy(null);
      return;
    }
    setTraceLoading(true);
    setTraceError(null);
    try {
      const res = await fetch(`/api/inventory/coils/${encodeURIComponent(coilId)}/genealogy`);
      const json = await res.json();
      if (!res.ok || !json.success) {
        throw new Error(json.error || 'خطا در دریافت شجره‌نامه کلاف');
      }
      setCoilGenealogy(json.data);
    } catch (err: any) {
      setTraceError(err.message || 'خطا در دریافت شجره‌نامه کلاف');
    } finally {
      setTraceLoading(false);
    }
  };

  const handleDownloadLedgerCsv = () => {
    const link = document.createElement('a');
    link.href = '/api/inventory/ledger?format=csv';
    link.download = `kpims-inventory-ledger-${new Date().toISOString().slice(0, 10)}.csv`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  };

  const handleRepairDuplicates = async () => {
    setRepairingDuplicates(true);
    setRepairResult(null);
    try {
      const res = await fetch('/api/inventory/reconciliation/repair-duplicates', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || !json.success) {
        throw new Error(json.error || 'خطا در اصلاح ردیف‌های تکراری و همسان‌سازی کلاف‌ها');
      }
      setRepairResult({
        type: 'success',
        message: json.message || 'ردیف‌های تکراری بدون کاردکس پاکسازی و وزن کلاف‌ها همسان‌سازی شد.',
      });
      (window as unknown as { __kpimsClearApiCache?: () => void }).__kpimsClearApiCache?.();
      invalidateErpCacheTags(['summary', 'transactions', 'coils', 'plans']);
      await Promise.all([onRefresh(), loadReconciliation()]);
    } catch (err: any) {
      setRepairResult({
        type: 'error',
        message: err?.message || 'خطا در ارتباط با سرور',
      });
    } finally {
      setRepairingDuplicates(false);
    }
  };

  const statusMeta = useMemo(() => {
    if (!report) {
      return {
        label: 'در حال بررسی...',
        tone: 'neutral' as const,
        Icon: RefreshCw,
      };
    }
    if (report.overallStatus === 'BALANCED') {
      return {
        label: 'دفتر کل متوازن',
        tone: 'positive' as const,
        Icon: CheckCircle2,
      };
    }
    if (report.overallStatus === 'WARNINGS') {
      return {
        label: `${toPersianDigits(report.summary.warningCount)} هشدار تراز`,
        tone: 'critical' as const,
        Icon: AlertTriangle,
      };
    }
    return {
      label: `${toPersianDigits(report.summary.errorCount)} مغایرت دفتری`,
      tone: 'negative' as const,
      Icon: AlertCircle,
    };
  }, [report]);

  const StatusIcon = statusMeta.Icon;

  type FamilyRow = {
    family: MaterialFamily;
    rowCount: number;
    physicalQty: number;
    availableQty: number;
    reservedQty: number;
    qualityHoldQty: number;
  };

  const materialFamilyRows: FamilyRow[] = useMemo(() => {
    if (!report) return [];
    return MATERIAL_FAMILIES_ORDER.map(fam => {
      const row = report.summary.byMaterialFamily[fam];
      if (!row) return null;
      return {
        family: fam,
        rowCount: row.rowCount,
        physicalQty: row.physicalQty,
        availableQty: row.availableQty,
        reservedQty: row.reservedQty,
        qualityHoldQty: row.qualityHoldQty,
      };
    }).filter((r): r is FamilyRow => Boolean(r));
  }, [report]);

  const familyColumns: FioriTableColumn<FamilyRow>[] = [
    {
      key: 'family',
      header: 'گروه کالا',
      render: row => (
        <span className="font-semibold text-[var(--fiori-text-primary)]">
          {MATERIAL_FAMILY_LABELS_FA[row.family]}
        </span>
      ),
    },
    {
      key: 'rowCount',
      header: 'ردیف',
      sortValue: row => row.rowCount,
      render: row => (
        <span className="font-mono text-[var(--fiori-text-secondary)] tabular-nums">
          {toPersianDigits(row.rowCount)}
        </span>
      ),
    },
    {
      key: 'physicalQty',
      header: 'فیزیکی',
      sortValue: row => row.physicalQty,
      render: row => (
        <span className="font-mono font-semibold text-[var(--fiori-text-primary)] tabular-nums">
          {formatNumber(row.physicalQty)}
        </span>
      ),
    },
    {
      key: 'availableQty',
      header: 'قابل استفاده',
      sortValue: row => row.availableQty,
      render: row => (
        <span className="font-mono text-[var(--fiori-positive)] font-semibold tabular-nums">
          {formatNumber(row.availableQty)}
        </span>
      ),
    },
    {
      key: 'reservedQty',
      header: 'رزرو',
      sortValue: row => row.reservedQty,
      render: row => (
        <span className="font-mono text-[var(--fiori-brand)] tabular-nums">
          {formatNumber(row.reservedQty)}
        </span>
      ),
    },
    {
      key: 'qualityHoldQty',
      header: 'قرنطینه/مسدود',
      sortValue: row => row.qualityHoldQty,
      render: row => (
        <span className="font-mono text-[var(--fiori-critical)] tabular-nums">
          {formatNumber(row.qualityHoldQty)}
        </span>
      ),
    },
  ];

  const discrepancyColumns: FioriTableColumn<ReconciliationDiscrepancy>[] = [
    {
      key: 'severity',
      header: 'سطح',
      sortValue: d => (d.severity === 'ERROR' ? 0 : 1),
      render: d => (
        <FioriObjectStatus
          tone={d.severity === 'ERROR' ? 'negative' : d.severity === 'WARNING' ? 'critical' : 'info'}
          label={d.severity === 'ERROR' ? 'خطا' : d.severity === 'WARNING' ? 'هشدار' : 'اطلاع'}
        />
      ),
    },
    {
      key: 'entityCode',
      header: 'کد / شناسه',
      sortValue: d => d.entityCode,
      render: d => (
        <span className="font-mono font-semibold text-[var(--fiori-text-primary)] fiori-ltr-code">
          {d.entityCode}
        </span>
      ),
    },
    {
      key: 'expectedValue',
      header: 'مقدار مورد انتظار',
      sortValue: d => d.expectedValue,
      render: d => (
        <span className="font-mono tabular-nums">
          {formatNumber(d.expectedValue)} {d.unit}
        </span>
      ),
    },
    {
      key: 'actualValue',
      header: 'مقدار ثبت‌شده',
      sortValue: d => d.actualValue,
      render: d => (
        <span className="font-mono tabular-nums">
          {formatNumber(d.actualValue)} {d.unit}
        </span>
      ),
    },
    {
      key: 'variance',
      header: 'اختلاف',
      sortValue: d => d.variance,
      render: d => (
        <span className="font-mono font-semibold text-[var(--fiori-negative)] tabular-nums">
          {d.variance >= 0 ? '+' : ''}
          {formatNumber(d.variance)} {d.unit}
        </span>
      ),
    },
    {
      key: 'messageFa',
      header: 'توضیح',
      render: d => <span className="text-[var(--fiori-text-primary)]">{d.messageFa}</span>,
    },
  ];

  const contractColumns: FioriTableColumn<ContractStockSummaryRow>[] = [
    {
      key: 'contractNumber',
      header: 'شماره قرارداد',
      sortValue: row => row.contractNumber,
      render: row => (
        <div>
          <div className="font-mono font-semibold text-[var(--fiori-text-primary)] fiori-ltr-code">
            {row.contractNumber}
          </div>
          <div className="text-[10px] text-[var(--fiori-text-secondary)]">{row.title}</div>
        </div>
      ),
    },
    {
      key: 'ownership',
      header: 'مشتری / مالکیت',
      sortValue: row => row.customerName,
      render: row => (
        <div>
          <div className="text-[var(--fiori-text-primary)]">{row.customerName}</div>
          <div className="text-[10px] text-[var(--fiori-text-secondary)]">
            {row.ownership === 'SAPCO_SUPPLIER_OWNED' ? 'امانی ساپکو' : 'ملکی شرکت'}
          </div>
        </div>
      ),
    },
    {
      key: 'totalReceivedKg',
      header: 'دریافتی (kg)',
      sortValue: row => row.totalReceivedKg,
      render: row => <span className="font-mono tabular-nums">{formatWeightKg(row.totalReceivedKg)}</span>,
    },
    {
      key: 'totalConsumedKg',
      header: 'مصرفی (kg)',
      sortValue: row => row.totalConsumedKg,
      render: row => <span className="font-mono tabular-nums">{formatWeightKg(row.totalConsumedKg)}</span>,
    },
    {
      key: 'ledgerClosingBalanceKg',
      header: 'مانده دفتر امانی',
      sortValue: row => row.ledgerClosingBalanceKg,
      render: row => (
        <span className="font-mono font-semibold text-[var(--fiori-text-primary)] tabular-nums">
          {formatWeightKg(row.ledgerClosingBalanceKg)}
        </span>
      ),
    },
    {
      key: 'warehouseStockKg',
      header: 'موجودی انبار',
      sortValue: row => row.warehouseStockKg,
      render: row => (
        <span className="font-mono font-semibold text-[var(--fiori-brand)] tabular-nums">
          {formatWeightKg(row.warehouseStockKg)}
        </span>
      ),
    },
    {
      key: 'split',
      header: 'آزاد / رزرو / قرنطینه',
      render: row => (
        <span className="font-mono text-[11px] tabular-nums whitespace-nowrap">
          <span className="text-[var(--fiori-positive)]">{formatNumber(row.availableStockKg)}</span> /{' '}
          <span className="text-[var(--fiori-brand)]">{formatNumber(row.reservedStockKg)}</span> /{' '}
          <span className="text-[var(--fiori-critical)]">{formatNumber(row.qualityHoldStockKg)}</span>
        </span>
      ),
    },
    {
      key: 'activeCoilsCount',
      header: 'کلاف فعال',
      sortValue: row => row.activeCoilsCount,
      render: row => (
        <span className="font-mono text-[11px] tabular-nums whitespace-nowrap">
          {toPersianDigits(row.activeCoilsCount)} رول ({formatWeightKg(row.activeCoilsRemainingKg)})
        </span>
      ),
    },
    {
      key: 'status',
      header: 'وضعیت',
      sortValue: row => row.status,
      render: row => (
        <FioriObjectStatus
          tone={row.status === 'BALANCED' ? 'positive' : 'critical'}
          label={
            row.status === 'BALANCED'
              ? 'متوازن'
              : `اختلاف ${row.varianceKg >= 0 ? '+' : ''}${formatNumber(row.varianceKg)} kg`
          }
        />
      ),
    },
  ];

  const auditIssueCount = report ? report.summary.errorCount + report.summary.warningCount : 0;

  return (
    <FioriDynamicPage
      title="تطبیق موجودی، انبارگردانی و رفع مغایرت خط تولید"
      subtitle={`اصلاح موجودی واقعی انبار (MvT 701/702)، مقایسه خروجی خط تولید با رسید انبار و ردیابی اسناد${
        report?.generatedAt ? ` · آخرین بروزرسانی: ${formatDateTime(report.generatedAt)}` : ''
      }`}
      status={
        <FioriObjectStatus
          tone={statusMeta.tone}
          icon={<StatusIcon className="w-3.5 h-3.5" />}
          label={statusMeta.label}
        />
      }
      collapsibleFilters={false}
      tabs={
        <FioriIconTabBar
          activeTab={activeTab}
          onChange={id => setActiveTab(id as ReconciliationTabKey)}
          tabs={[
            {
              id: 'CYCLE_COUNT',
              label: 'انبارگردانی و اصلاح موجودی واقعی',
              icon: <ClipboardCheck className="w-3.5 h-3.5" />,
              count: balances.length,
              badgeTone: 'brand',
            },
            {
              id: 'MO_VS_STOCK',
              label: 'تطبیق خط تولید (MO) با انبار',
              icon: <Factory className="w-3.5 h-3.5" />,
              count: moIssueCount > 0 ? moIssueCount : undefined,
              badgeTone: moIssueCount > 0 ? 'critical' : 'neutral',
            },
            {
              id: 'FOUR_WAY_AUDIT',
              label: 'تراز چهارطرفه و قراردادها',
              icon: <ShieldCheck className="w-3.5 h-3.5" />,
              count: auditIssueCount > 0 ? auditIssueCount : undefined,
              badgeTone: report?.summary.errorCount ? 'negative' : auditIssueCount > 0 ? 'critical' : 'neutral',
            },
            {
              id: 'TRACEABILITY',
              label: 'ردیابی اسناد و کلاف',
              icon: <GitBranch className="w-3.5 h-3.5" />,
            },
          ]}
        />
      }
      headerActions={
        <div className="flex items-center gap-2 shrink-0 flex-wrap">
          <button
            type="button"
            onClick={handleDownloadLedgerCsv}
            className="sap-btn-standard flex items-center gap-1.5 px-3 py-1.5 text-xs cursor-pointer whitespace-nowrap shrink-0"
          >
            <Download className="w-3.5 h-3.5 text-[var(--fiori-brand)]" />
            <span>خروجی اکسل کاردکس</span>
          </button>
          <button
            type="button"
            onClick={async () => {
              await Promise.all([onRefresh(), loadReconciliation(), loadProductionComparison()]);
            }}
            disabled={loading || moLoading}
            className="sap-btn-emphasized flex items-center gap-1.5 px-3 py-1.5 text-xs cursor-pointer disabled:opacity-60 whitespace-nowrap shrink-0"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading || moLoading ? 'animate-spin' : ''}`} />
            <span>بروزرسانی</span>
          </button>
        </div>
      }
    >
      {loadError && (
        <FioriMessageStrip tone="error">
          {loadError}
        </FioriMessageStrip>
      )}

      {/* TAB 1: CYCLE COUNT & LIVE STOCK ADJUSTMENT */}
      {activeTab === 'CYCLE_COUNT' && (
        <div className="space-y-4">
          {/* Clear 3-Way Action Guide (No Nested Cards, No Thick Side Borders) */}
          <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
            <div className="p-3.5 rounded-[var(--fiori-radius-md)] border border-[var(--fiori-border-default)] bg-[var(--fiori-bg-surface)] space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-bold text-[var(--fiori-text-primary)]">
                  ۱. شمارش و تعدیل انبارگردانی (۷۰۱ / ۷۰۲)
                </span>
                <span className="text-[11px] font-mono text-[var(--fiori-brand)]">همین جدول</span>
              </div>
              <p className="text-[11px] text-[var(--fiori-text-secondary)] leading-relaxed">
                اگر شمارش واقعی شما با مانده سیستم فرق دارد (مثلاً خطای تاریخی، ضایعات ثبت‌نشده یا کسری/مازاد واقعی)، عدد شمارش‌شده را در جدول زیر وارد و «ثبت تعدیل» را بزنید.
              </p>
            </div>

            <div className="p-3.5 rounded-[var(--fiori-radius-md)] border border-[var(--fiori-border-default)] bg-[var(--fiori-bg-surface)] flex flex-col justify-between gap-2">
              <div className="space-y-1">
                <span className="text-xs font-bold text-[var(--fiori-text-primary)] block">
                  ۲. ابطال رسید یا حواله اشتباه / تکراری
                </span>
                <p className="text-[11px] text-[var(--fiori-text-secondary)] leading-relaxed">
                  اگر موجودی به خاطر صدور دو سند رسید (مثلاً دو بار ثبت RCV-AUTO) دو برابر شده، به‌جای تعدیل انبارگردانی، سند اضافه را در اسناد انبار ابطال کنید.
                </p>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setActiveTab('MO_VS_STOCK')}
                  className="sap-btn-standard px-2.5 py-1 text-[11px] cursor-pointer whitespace-nowrap shrink-0"
                >
                  بررسی رسیدهای MO
                </button>
                <button
                  type="button"
                  onClick={() => router.navigate({ tab: 'inventory', inventorySubTab: 'MOVEMENT' })}
                  className="text-[11px] font-semibold text-[var(--fiori-brand)] hover:underline inline-flex items-center gap-1 cursor-pointer whitespace-nowrap shrink-0"
                >
                  <span>رفتن به اسناد انبار</span>
                  <ExternalLink className="w-3 h-3" />
                </button>
              </div>
            </div>

            <div className="p-3.5 rounded-[var(--fiori-radius-md)] border border-[var(--fiori-border-default)] bg-[var(--fiori-bg-surface)] flex flex-col justify-between gap-2">
              <div className="space-y-1">
                <span className="text-xs font-bold text-[var(--fiori-text-primary)] block">
                  ۳. بستن صف باز یا مراحل پایان‌نیافته خط
                </span>
                <p className="text-[11px] text-[var(--fiori-text-secondary)] leading-relaxed">
                  اگر قطعات عملاً تولید شده ولی در صف مرحله آخر دستور ساخت مانده یا عملیات بسته نشده، در مدیریت MO دکمه «پایان و رسید انبار» را بزنید.
                </p>
              </div>
              <div>
                <button
                  type="button"
                  onClick={() => router.navigate({ tab: 'wip', wipSubTab: 'UNIFIED_DIRECTORY' })}
                  className="text-[11px] font-semibold text-[var(--fiori-brand)] hover:underline inline-flex items-center gap-1 cursor-pointer whitespace-nowrap shrink-0"
                >
                  <span>مدیریت دستورات ساخت (MO)</span>
                  <ExternalLink className="w-3 h-3" />
                </button>
              </div>
            </div>
          </div>

          {countFeedback && (
            <FioriMessageStrip
              tone={countFeedback.type === 'success' ? 'success' : 'error'}
              onClose={() => setCountFeedback(null)}
            >
              {countFeedback.message}
            </FioriMessageStrip>
          )}

          {/* Filter & Action Toolbar */}
          <div className="sap-card p-3 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2.5">
              <div className="flex flex-wrap items-center gap-2 flex-1 min-w-[260px]">
                <select
                  value={selectedWarehouseFilter}
                  onChange={e => setSelectedWarehouseFilter(e.target.value)}
                  className="bg-[var(--fiori-bg-surface)] border border-[var(--fiori-border-input)] rounded-[var(--fiori-radius-sm)] px-2.5 py-1.5 text-xs text-[var(--fiori-text-primary)] focus:outline-none focus:border-[var(--fiori-brand)]"
                >
                  <option value="ALL">همه انبارها ({toPersianDigits(balances.length)} ردیف)</option>
                  {warehouses.map(w => (
                    <option key={w.id} value={w.id}>
                      {w.name} ({toPersianDigits(warehouseCountsSummary.get(w.id) || 0)})
                    </option>
                  ))}
                </select>

                <div className="relative flex-1 min-w-[200px] max-w-sm">
                  <Search className="w-3.5 h-3.5 text-[var(--fiori-text-muted)] absolute right-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    type="text"
                    value={countSearch}
                    onChange={e => setCountSearch(e.target.value)}
                    placeholder="جستجو با کد کالا، نام قطعه، بچ یا جایگاه..."
                    className="fiori-input w-full pr-8 pl-2.5 py-1.5 text-xs"
                  />
                </div>

                <label className="inline-flex items-center gap-1.5 text-xs text-[var(--fiori-text-secondary)] cursor-pointer select-none px-2 py-1 rounded-[var(--fiori-radius-sm)] border border-[var(--fiori-border-subtle)] bg-[var(--fiori-bg-subtle)]">
                  <input
                    type="checkbox"
                    checked={showOnlyEditedVariance}
                    onChange={e => setShowOnlyEditedVariance(e.target.checked)}
                    className="accent-[var(--fiori-brand)] cursor-pointer"
                  />
                  <span className="whitespace-nowrap">فقط ردیف‌های تغییر داده‌شده</span>
                </label>

                <ClearFiltersButton
                  visible={
                    selectedWarehouseFilter !== 'ALL' ||
                    countSearch.trim().length > 0 ||
                    showOnlyEditedVariance
                  }
                  onClick={() => {
                    setSelectedWarehouseFilter('ALL');
                    setCountSearch('');
                    setShowOnlyEditedVariance(false);
                  }}
                />
              </div>

              <button
                type="button"
                onClick={() => setShowNewItemForm(v => !v)}
                className="sap-btn-standard inline-flex items-center gap-1.5 px-3 py-1.5 text-xs cursor-pointer whitespace-nowrap shrink-0"
              >
                <Plus className="w-3.5 h-3.5 text-[var(--fiori-brand)]" />
                <span>{showNewItemForm ? 'بستن فرم کالای جدید' : 'ثبت موجودی کالای جدید در انبار'}</span>
              </button>
            </div>

            {/* Optional Add/Count Part With 0 Balance */}
            {showNewItemForm && (
              <form
                onSubmit={handleSubmitNewItemCount}
                className="p-3 rounded-[var(--fiori-radius-sm)] border border-[var(--fiori-brand-border)] bg-[var(--fiori-brand-bg)]/40 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-2.5 items-end"
              >
                <div>
                  <label className="block text-[11px] font-semibold text-[var(--fiori-text-primary)] mb-1">
                    انبار مقصد
                  </label>
                  <select
                    value={newItemWarehouseId}
                    onChange={e => setNewItemWarehouseId(e.target.value)}
                    className="fiori-input w-full px-2.5 py-1.5 text-xs"
                  >
                    {warehouses.map(w => (
                      <option key={w.id} value={w.id}>
                        {w.name}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="lg:col-span-2">
                  <label className="block text-[11px] font-semibold text-[var(--fiori-text-primary)] mb-1">
                    انتخاب کالا از فهرست قطعات
                  </label>
                  <SearchableSelect
                    options={parts.map(p => ({
                      value: p.id,
                      label: `${p.code} — ${p.name}`,
                      badge: p.unit,
                    }))}
                    value={newItemPartId}
                    onChange={val => setNewItemPartId(val)}
                    placeholder="جستجو و انتخاب قطعه..."
                    searchPlaceholder="کد یا نام قطعه..."
                  />
                </div>

                <div>
                  <label className="block text-[11px] font-semibold text-[var(--fiori-text-primary)] mb-1">
                    مقدار شمارش‌شده
                  </label>
                  <input
                    type="number"
                    step="any"
                    min={0}
                    value={newItemQty}
                    onChange={e => setNewItemQty(e.target.value)}
                    placeholder="مثلاً 1200"
                    className="fiori-input w-full px-2.5 py-1.5 text-xs font-mono tabular-nums"
                    required
                  />
                </div>

                <div className="flex items-center gap-2">
                  <div className="flex-1 min-w-0">
                    <label className="block text-[11px] font-semibold text-[var(--fiori-text-primary)] mb-1">
                      علت / صورتجلسه
                    </label>
                    <input
                      type="text"
                      value={newItemReason}
                      onChange={e => setNewItemReason(e.target.value)}
                      className="fiori-input w-full px-2.5 py-1.5 text-xs"
                      required
                    />
                  </div>
                  <button
                    type="submit"
                    disabled={submittingNewItem}
                    className="sap-btn-emphasized px-3 py-1.5 text-xs cursor-pointer whitespace-nowrap shrink-0 mt-5 disabled:opacity-50"
                  >
                    {submittingNewItem ? 'در حال ثبت...' : 'ثبت سند'}
                  </button>
                </div>
              </form>
            )}

            {/* Inline Editable Cycle-Count Table */}
            <div className="overflow-x-auto border border-[var(--fiori-border-default)] rounded-[var(--fiori-radius-sm)]">
              <table className="w-full text-right border-collapse text-xs">
                <thead>
                  <tr className="bg-[var(--fiori-bg-subtle)] border-b border-[var(--fiori-border-default)] text-[11px] text-[var(--fiori-text-secondary)] font-semibold">
                    <th className="py-2 px-3">کد و نام کالا</th>
                    <th className="py-2 px-3">انبار · جایگاه · بچ</th>
                    <th className="py-2 px-3">موجودی سیستم (کاردکس)</th>
                    <th className="py-2 px-3 w-40">شمارش واقعی شما</th>
                    <th className="py-2 px-3">اختلاف و نوع سند</th>
                    <th className="py-2 px-3 min-w-[180px]">علت تعدیل</th>
                    <th className="py-2 px-3 text-left">اقدام</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--fiori-border-subtle)] bg-[var(--fiori-bg-surface)]">
                  {filteredBalances.length === 0 ? (
                    <tr>
                      <td colSpan={7} className="py-8">
                        <EmptyState
                          variant="SEARCH_NO_MATCH"
                          compact
                          title="ردیف موجودی متناسب با فیلتر یافت نشد"
                          description="فیلتر انبار یا جستجو را تغییر دهید یا از دکمه «ثبت موجودی کالای جدید در انبار» استفاده کنید."
                        />
                      </td>
                    </tr>
                  ) : (
                    filteredBalances.map(bal => {
                      const bookQty = Number(bal.physicalQty || 0);
                      const reserved = Number(bal.reservedQty || 0);
                      const hold =
                        Number(bal.qualityInspectionQty || 0) + Number(bal.blockedQty || 0);
                      const protectedFloor = Math.round((reserved + hold) * 1000) / 1000;
                      const rawInput = rowCounts[bal.id];
                      const hasEdited = rawInput !== undefined && rawInput.trim() !== '';
                      const parsedCount = hasEdited ? Number(rawInput) : NaN;
                      const isValidNum = hasEdited && Number.isFinite(parsedCount) && parsedCount >= 0;
                      const variance = isValidNum
                        ? Math.round((parsedCount - bookQty) * 1000) / 1000
                        : 0;
                      const belowFloor = isValidNum && parsedCount + 0.01 < protectedFloor;
                      const isBusy = submittingRowId === bal.id;

                      return (
                        <tr
                          key={bal.id}
                          className="hover:bg-[var(--fiori-bg-hover)] transition-colors"
                        >
                          <td className="py-2 px-3 align-middle">
                            <div className="font-mono font-bold text-[var(--fiori-brand)] fiori-ltr-code inline-block">
                              {bal.partCode}
                            </div>
                            <div className="text-[var(--fiori-text-primary)] font-medium truncate max-w-[230px]">
                              {bal.partName}
                            </div>
                          </td>
                          <td className="py-2 px-3 align-middle text-[11px] text-[var(--fiori-text-secondary)]">
                            <div className="font-medium text-[var(--fiori-text-primary)]">
                              {bal.warehouseName || bal.warehouseId}
                            </div>
                            <div className="font-mono text-[10px] text-[var(--fiori-text-muted)]">
                              {[
                                bal.locationCode || null,
                                bal.lotNumber ? `بچ ${bal.lotNumber}` : null,
                                bal.contractNumber ? `قرارداد ${bal.contractNumber}` : null,
                              ]
                                .filter(Boolean)
                                .join(' · ') || '—'}
                            </div>
                          </td>
                          <td className="py-2 px-3 align-middle tabular-nums">
                            <div className="font-mono font-bold text-[var(--fiori-text-primary)]">
                              {formatNumber(bookQty)}{' '}
                              <span className="text-[10px] font-normal text-[var(--fiori-text-secondary)]">
                                {bal.unit}
                              </span>
                            </div>
                            {(reserved > 0 || hold > 0) && (
                              <div className="text-[10px] text-[var(--fiori-text-muted)]">
                                {reserved > 0 ? `رزرو: ${formatNumber(reserved)}` : ''}
                                {reserved > 0 && hold > 0 ? ' · ' : ''}
                                {hold > 0 ? `قرنطینه: ${formatNumber(hold)}` : ''}
                              </div>
                            )}
                          </td>
                          <td className="py-2 px-3 align-middle">
                            <input
                              type="number"
                              step="any"
                              min={0}
                              value={rawInput ?? ''}
                              onChange={e =>
                                setRowCounts(prev => ({ ...prev, [bal.id]: e.target.value }))
                              }
                              placeholder={String(bookQty)}
                              className={`fiori-input w-32 px-2 py-1 text-xs font-mono font-bold tabular-nums ${
                                belowFloor
                                  ? 'border-[var(--fiori-negative)] bg-[var(--fiori-negative-bg)]'
                                  : ''
                              }`}
                            />
                          </td>
                          <td className="py-2 px-3 align-middle tabular-nums whitespace-nowrap">
                            {!hasEdited ? (
                              <span className="text-[11px] text-[var(--fiori-text-muted)]">
                                عدد واقعی را وارد کنید
                              </span>
                            ) : !isValidNum ? (
                              <FioriObjectStatus tone="negative" label="عدد نامعتبر" />
                            ) : belowFloor ? (
                              <FioriObjectStatus
                                tone="negative"
                                label={`کمتر از کف (${formatNumber(protectedFloor)})`}
                              />
                            ) : Math.abs(variance) <= 1e-6 ? (
                              <FioriObjectStatus tone="positive" label="مطابق سیستم" />
                            ) : variance > 0 ? (
                              <FioriObjectStatus
                                tone="positive"
                                label={`+${formatNumber(variance)} مازاد (۷۰۱)`}
                              />
                            ) : (
                              <FioriObjectStatus
                                tone="critical"
                                label={`${formatNumber(variance)} کسری (۷۰۲)`}
                              />
                            )}
                          </td>
                          <td className="py-2 px-3 align-middle">
                            <input
                              type="text"
                              value={rowReasons[bal.id] ?? ''}
                              onChange={e =>
                                setRowReasons(prev => ({ ...prev, [bal.id]: e.target.value }))
                              }
                              placeholder="شمارش فیزیکی / صورتجلسه انبار..."
                              className="fiori-input w-full px-2 py-1 text-[11px]"
                            />
                          </td>
                          <td className="py-2 px-3 align-middle text-left">
                            <button
                              type="button"
                              onClick={() => handleSubmitRowCount(bal)}
                              disabled={isBusy || !isValidNum || belowFloor || Math.abs(variance) <= 1e-6}
                              className="sap-btn-emphasized px-2.5 py-1 text-[11px] cursor-pointer disabled:opacity-40 whitespace-nowrap shrink-0"
                            >
                              {isBusy ? 'در حال ثبت...' : 'ثبت تعدیل'}
                            </button>
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* TAB 2: PRODUCTION (MO) VS WAREHOUSE RECEIPTS */}
      {activeTab === 'MO_VS_STOCK' && (
        <div className="space-y-3">
          <FioriMessageStrip tone="info" compact>
            این جدول خروجی سالم ثبت‌شده در آخرین مرحله هر دستور ساخت (خط تولید) را با جمع اسناد رسید قطعی ثبت‌شده در انبار مقایسه می‌کند تا بلافاصله دستورهایی که «رسید تکراری»، «رسید ناقص» یا «صف باز روی ایستگاه» دارند مشخص شوند.
          </FioriMessageStrip>

          <div className="sap-card p-3 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2.5">
              <div className="flex flex-wrap items-center gap-2 flex-1 min-w-[260px]">
                <div className="relative flex-1 min-w-[220px] max-w-sm">
                  <Search className="w-3.5 h-3.5 text-[var(--fiori-text-muted)] absolute right-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    type="text"
                    value={moSearch}
                    onChange={e => setMoSearch(e.target.value)}
                    placeholder="جستجو با شماره MO، کد کالا یا شماره سند رسید..."
                    className="fiori-input w-full pr-8 pl-2.5 py-1.5 text-xs"
                  />
                </div>
                <label className="inline-flex items-center gap-1.5 text-xs text-[var(--fiori-text-secondary)] cursor-pointer select-none px-2 py-1 rounded-[var(--fiori-radius-sm)] border border-[var(--fiori-border-subtle)] bg-[var(--fiori-bg-subtle)]">
                  <input
                    type="checkbox"
                    checked={moOnlyIssues}
                    onChange={e => setMoOnlyIssues(e.target.checked)}
                    className="accent-[var(--fiori-brand)] cursor-pointer"
                  />
                  <span className="whitespace-nowrap">فقط دستورات دارای اختلاف یا صف باز</span>
                </label>
                <ClearFiltersButton
                  visible={moSearch.trim().length > 0 || moOnlyIssues}
                  onClick={() => {
                    setMoSearch('');
                    setMoOnlyIssues(false);
                  }}
                />
              </div>
              <span className="text-[11px] text-[var(--fiori-text-secondary)] tabular-nums">
                نمایش {toPersianDigits(moComparisonRows.length)} دستور ساخت
              </span>
            </div>

            <div className="overflow-x-auto border border-[var(--fiori-border-default)] rounded-[var(--fiori-radius-sm)]">
              <table className="w-full text-right border-collapse text-xs">
                <thead>
                  <tr className="bg-[var(--fiori-bg-subtle)] border-b border-[var(--fiori-border-default)] text-[11px] text-[var(--fiori-text-secondary)] font-semibold">
                    <th className="py-2 px-3">دستور ساخت و قطعه</th>
                    <th className="py-2 px-3">هدف برنامه</th>
                    <th className="py-2 px-3">تولید سالم خط</th>
                    <th className="py-2 px-3">جمع رسید انبار</th>
                    <th className="py-2 px-3">صف باز خط</th>
                    <th className="py-2 px-3">وضعیت تطبیق</th>
                    <th className="py-2 px-3 text-left">اقدام اصلاحی</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--fiori-border-subtle)] bg-[var(--fiori-bg-surface)]">
                  {moComparisonRows.length === 0 ? (
                    <tr>
                      <td colSpan={7} className="py-8">
                        <EmptyState
                          variant="NO_DATA"
                          compact
                          title="دستور ساختی برای نمایش یافت نشد"
                          description="فیلتر را پاک کنید یا از دکمه بروزرسانی استفاده کنید."
                        />
                      </td>
                    </tr>
                  ) : (
                    moComparisonRows.map(row => (
                      <tr key={row.moId} className="hover:bg-[var(--fiori-bg-hover)] transition-colors">
                        <td className="py-2 px-3 align-middle">
                          <div className="font-mono font-bold text-[var(--fiori-brand)] fiori-ltr-code inline-block">
                            {row.moNumber}
                          </div>
                          <div className="text-[var(--fiori-text-primary)] font-medium truncate max-w-[240px]">
                            <span className="font-mono text-[11px] text-[var(--fiori-text-secondary)] ml-1">
                              {row.partCode}
                            </span>
                            {row.partName}
                          </div>
                        </td>
                        <td className="py-2 px-3 align-middle font-mono tabular-nums">
                          {formatNumber(row.targetQty)}
                        </td>
                        <td className="py-2 px-3 align-middle font-mono font-semibold text-[var(--fiori-positive)] tabular-nums">
                          {formatNumber(row.lineGoodQty)}
                        </td>
                        <td className="py-2 px-3 align-middle tabular-nums">
                          <div className="font-mono font-semibold text-[var(--fiori-text-primary)]">
                            {formatNumber(row.receiptedQty)}
                          </div>
                          {row.receiptDocsCount > 0 && (
                            <div className="text-[10px] text-[var(--fiori-text-muted)]">
                              {toPersianDigits(row.receiptDocsCount)} سند ({row.receiptDocNumbers.slice(0, 2).join('، ')}
                              {row.receiptDocsCount > 2 ? '…' : ''})
                            </div>
                          )}
                        </td>
                        <td className="py-2 px-3 align-middle font-mono tabular-nums">
                          {row.openQueueQty > 0 ? (
                            <span className="font-semibold text-[var(--fiori-critical)]">
                              {formatNumber(row.openQueueQty)}
                            </span>
                          ) : (
                            <span className="text-[var(--fiori-text-muted)]">۰</span>
                          )}
                        </td>
                        <td className="py-2 px-3 align-middle whitespace-nowrap">
                          {row.issueKind === 'DUPLICATE_RECEIPT' ? (
                            <FioriObjectStatus
                              tone="negative"
                              label={`رسید اضافه (+${formatNumber(row.varianceQty)})`}
                            />
                          ) : row.issueKind === 'MISSING_RECEIPT' ? (
                            <FioriObjectStatus
                              tone="critical"
                              label={`کسری رسید (${formatNumber(row.varianceQty)})`}
                            />
                          ) : row.issueKind === 'OPEN_QUEUE' ? (
                            <FioriObjectStatus
                              tone="critical"
                              label={`صف/مرحله باز (${toPersianDigits(row.openOpsCount)} مرحله)`}
                            />
                          ) : (
                            <FioriObjectStatus tone="positive" label="متوازن" />
                          )}
                        </td>
                        <td className="py-2 px-3 align-middle text-left">
                          <div className="flex items-center justify-end gap-1.5">
                            <button
                              type="button"
                              onClick={() =>
                                router.navigate({
                                  tab: 'inventory',
                                  inventorySubTab: 'MOVEMENT',
                                  docQuery: row.moNumber,
                                })
                              }
                              className="sap-btn-standard px-2 py-1 text-[11px] cursor-pointer whitespace-nowrap shrink-0"
                              title="مشاهده و ابطال اسناد رسید تکراری مربوط به این MO"
                            >
                              اسناد رسید
                            </button>
                            <button
                              type="button"
                              onClick={() =>
                                router.navigate({
                                  tab: 'wip',
                                  wipSubTab: 'UNIFIED_DIRECTORY',
                                  moId: row.moId,
                                })
                              }
                              className="sap-btn-standard px-2 py-1 text-[11px] cursor-pointer whitespace-nowrap shrink-0"
                              title="باز کردن دستور ساخت برای بستن عملیات یا بررسی مراحل"
                            >
                              مدیریت MO
                            </button>
                          </div>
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

      {/* TAB 3: 4-WAY LEDGER INTEGRITY & SAPCO CONTRACTS */}
      {activeTab === 'FOUR_WAY_AUDIT' && (
        <div className="space-y-4">
          {repairResult && (
            <FioriMessageStrip
              tone={repairResult.type === 'success' ? 'success' : 'error'}
              onClose={() => setRepairResult(null)}
            >
              {repairResult.message}
            </FioriMessageStrip>
          )}

          {report && (
            <>
              {/* Clean 6-metric overview strip */}
              <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-6 gap-3">
                <div className="bg-[var(--fiori-bg-surface)] border border-[var(--fiori-border-default)] rounded-[var(--fiori-radius-md)] p-3">
                  <div className="text-[11px] text-[var(--fiori-text-secondary)]">موجودی فیزیکی کل</div>
                  <div className="text-sm font-bold text-[var(--fiori-text-primary)] mt-1 font-mono tabular-nums">
                    {formatWeightKg(report.summary.totalPhysicalKg)}
                  </div>
                  <div className="text-[10px] text-[var(--fiori-text-muted)] mt-0.5 tabular-nums">
                    {toPersianDigits(report.summary.totalStockRows)} ردیف
                  </div>
                </div>

                <div className="bg-[var(--fiori-bg-surface)] border border-[var(--fiori-border-default)] rounded-[var(--fiori-radius-md)] p-3">
                  <div className="text-[11px] text-[var(--fiori-text-secondary)]">قابل استفاده (آزاد)</div>
                  <div className="text-sm font-bold text-[var(--fiori-positive)] mt-1 font-mono tabular-nums">
                    {formatWeightKg(report.summary.totalAvailableKg)}
                  </div>
                  <div className="text-[10px] text-[var(--fiori-text-muted)] mt-0.5">منهای رزرو فعال</div>
                </div>

                <div className="bg-[var(--fiori-bg-surface)] border border-[var(--fiori-border-default)] rounded-[var(--fiori-radius-md)] p-3">
                  <div className="text-[11px] text-[var(--fiori-text-secondary)]">رزرو خطوط تولید</div>
                  <div className="text-sm font-bold text-[var(--fiori-brand)] mt-1 font-mono tabular-nums">
                    {formatWeightKg(report.summary.totalReservedKg)}
                  </div>
                  <div className="text-[10px] text-[var(--fiori-text-muted)] mt-0.5 tabular-nums">
                    {toPersianDigits(report.summary.activeReservationsCount)} رزرو
                  </div>
                </div>

                <div className="bg-[var(--fiori-bg-surface)] border border-[var(--fiori-border-default)] rounded-[var(--fiori-radius-md)] p-3">
                  <div className="text-[11px] text-[var(--fiori-text-secondary)]">قرنطینه و مسدود</div>
                  <div className="text-sm font-bold text-[var(--fiori-critical)] mt-1 font-mono tabular-nums">
                    {formatWeightKg(report.summary.totalQualityHoldKg)}
                  </div>
                  <div className="text-[10px] text-[var(--fiori-text-muted)] mt-0.5 tabular-nums">
                    QI: {formatWeightKg(report.summary.totalQualityInspectionKg)}
                  </div>
                </div>

                <div className="bg-[var(--fiori-bg-surface)] border border-[var(--fiori-border-default)] rounded-[var(--fiori-radius-md)] p-3">
                  <div className="text-[11px] text-[var(--fiori-text-secondary)]">مانده کلاف‌های ورق</div>
                  <div className="text-sm font-bold text-[var(--fiori-text-primary)] mt-1 font-mono tabular-nums">
                    {formatWeightKg(report.summary.activeCoilsRemainingKg)}
                  </div>
                  <div className="text-[10px] text-[var(--fiori-text-muted)] mt-0.5 tabular-nums">
                    از {toPersianDigits(report.summary.totalPhysicalCoils)} کلاف
                  </div>
                </div>

                <div className="bg-[var(--fiori-bg-surface)] border border-[var(--fiori-border-default)] rounded-[var(--fiori-radius-md)] p-3">
                  <div className="text-[11px] text-[var(--fiori-text-secondary)]">وضعیت مغایرت دفتری</div>
                  <div
                    className={`text-sm font-bold mt-1 font-mono tabular-nums ${
                      report.summary.errorCount > 0
                        ? 'text-[var(--fiori-negative)]'
                        : report.summary.warningCount > 0
                        ? 'text-[var(--fiori-critical)]'
                        : 'text-[var(--fiori-positive)]'
                    }`}
                  >
                    {toPersianDigits(report.summary.errorCount)} خطا · {toPersianDigits(report.summary.warningCount)} هشدار
                  </div>
                  <div className="text-[10px] text-[var(--fiori-text-muted)] mt-0.5 tabular-nums">
                    {toPersianDigits(report.summary.activeContractsCount)} قرارداد فعال
                  </div>
                </div>
              </div>

              {(report.summary.errorCount > 0 || report.summary.warningCount > 0) && (
                <div className="flex items-center justify-between gap-3 p-3 rounded-[var(--fiori-radius-md)] border border-[var(--fiori-critical-border)] bg-[var(--fiori-critical-bg)]">
                  <div className="text-xs text-[var(--fiori-text-primary)]">
                    <strong>اصلاح خودکار مغایرت‌های دفتری:</strong> ردیف‌های تکراری بدون کاردکس و اختلاف وزن باقی‌مانده کلاف‌ها با این ابزار همسان‌سازی می‌شوند.
                  </div>
                  <button
                    type="button"
                    onClick={handleRepairDuplicates}
                    disabled={repairingDuplicates || loading}
                    className="sap-btn-standard flex items-center gap-1.5 px-3 py-1.5 text-xs text-[var(--fiori-critical)] border-[var(--fiori-critical-border)] bg-[var(--fiori-bg-surface)] cursor-pointer disabled:opacity-50 whitespace-nowrap shrink-0"
                  >
                    <Wrench className={`w-3.5 h-3.5 ${repairingDuplicates ? 'animate-spin' : ''}`} />
                    <span>{repairingDuplicates ? 'در حال اصلاح...' : 'اصلاح خودکار ردیف‌های تکراری'}</span>
                  </button>
                </div>
              )}

              <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                <div className="sap-card overflow-hidden">
                  <FioriToolbar
                    variant="section"
                    title="کنترل‌های خودکار یکپارچگی انبار"
                    subtitle="۵ کنترل اصلی دفتر کل"
                    startContent={<ShieldCheck className="w-4 h-4 text-[var(--fiori-brand)] shrink-0" />}
                  />
                  <div className="p-3.5 space-y-2">
                    {report.checks.map(check => (
                      <div
                        key={check.key}
                        className="p-2.5 rounded-[var(--fiori-radius-sm)] border border-[var(--fiori-border-subtle)] bg-[var(--fiori-bg-subtle)] flex items-start justify-between gap-2.5"
                      >
                        <div className="space-y-0.5">
                          <div className="text-xs font-semibold text-[var(--fiori-text-primary)]">{check.titleFa}</div>
                          <div className="text-[11px] text-[var(--fiori-text-secondary)]">{check.detailFa}</div>
                        </div>
                        <FioriObjectStatus
                          tone={
                            check.status === 'PASS'
                              ? 'positive'
                              : check.status === 'WARNING'
                              ? 'critical'
                              : 'negative'
                          }
                          label={
                            check.status === 'PASS'
                              ? 'متوازن'
                              : check.status === 'WARNING'
                              ? `هشدار (${toPersianDigits(check.issueCount)})`
                              : `مغایرت (${toPersianDigits(check.issueCount)})`
                          }
                        />
                      </div>
                    ))}
                  </div>
                </div>

                <FioriDataTable<FamilyRow>
                  data={materialFamilyRows}
                  columns={familyColumns}
                  rowKey={row => row.family}
                  compact
                  toolbar={
                    <FioriToolbar
                      variant="table"
                      title="تفکیک موجودی به تفکیک گروه کالا"
                      subtitle="ورق، پیچ‌ومهره، لاستیک، WIP، محصول"
                      startContent={<Layers className="w-4 h-4 text-[var(--fiori-brand)] shrink-0" />}
                    />
                  }
                  emptyState={<EmptyState variant="NO_DATA" compact />}
                />
              </div>

              {report.discrepancies.length > 0 && (
                <FioriDataTable<ReconciliationDiscrepancy>
                  data={report.discrepancies}
                  columns={discrepancyColumns}
                  rowKey={d => d.id}
                  compact
                  toolbar={
                    <FioriToolbar
                      variant="table"
                      title="فهرست مغایرت‌ها و هشدارهای نیازمند اقدام"
                      count={report.discrepancies.length}
                      countLabel="مورد"
                      startContent={<AlertTriangle className="w-4 h-4 text-[var(--fiori-critical)] shrink-0" />}
                    />
                  }
                />
              )}

              {report.contractSummaries.length > 0 && (
                <FioriDataTable<ContractStockSummaryRow>
                  data={report.contractSummaries}
                  columns={contractColumns}
                  rowKey={row => row.contractId}
                  compact
                  toolbar={
                    <FioriToolbar
                      variant="table"
                      title="تطبیق موجودی به تفکیک قرارداد و حساب امانی ساپکو"
                      count={report.contractSummaries.length}
                      countLabel="قرارداد"
                      startContent={<FileText className="w-4 h-4 text-[var(--fiori-brand)] shrink-0" />}
                    />
                  }
                />
              )}
            </>
          )}
        </div>
      )}

      {/* TAB 4: DOCUMENT & COIL TRACEABILITY */}
      {activeTab === 'TRACEABILITY' && (
        <div className="sap-card overflow-hidden">
          <FioriToolbar
            variant="section"
            title="ردیابی زنجیره اسناد و شجره‌نامه کلاف (Traceability)"
            subtitle="رهگیری کامل مسیر ورق، دستور ساخت، حواله مصرف و رسید انبار"
            startContent={<GitBranch className="w-4 h-4 text-[var(--fiori-brand)] shrink-0" />}
          />

          <div className="p-4 space-y-3">
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
              <form onSubmit={handleRunDocumentTrace} className="flex items-center gap-2">
                <div className="relative flex-1">
                  <Search className="w-3.5 h-3.5 text-[var(--fiori-text-secondary)] absolute right-2.5 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    value={traceQuery}
                    onChange={e => setTraceQuery(e.target.value)}
                    placeholder="شماره سند، دستور ساخت (MO)، سفارش مشتری یا کد کالا..."
                    className="w-full pr-8 pl-2.5 py-1.5 bg-[var(--fiori-bg-surface)] border border-[var(--fiori-border-input)] rounded-[var(--fiori-radius-sm)] text-xs text-[var(--fiori-text-primary)] focus:outline-none focus:border-[var(--fiori-brand)]"
                  />
                </div>
                <button
                  type="submit"
                  disabled={traceLoading}
                  className="sap-btn-emphasized px-3 py-1.5 text-xs cursor-pointer whitespace-nowrap shrink-0"
                >
                  جستجوی زنجیره اسناد
                </button>
              </form>

              <div className="flex items-center gap-2">
                <ArrowLeftRight className="w-3.5 h-3.5 text-[var(--fiori-text-secondary)] shrink-0" />
                <div className="flex-1 min-w-0">
                  <SearchableSelect
                    options={coils.map(c => ({
                      value: c.id,
                      label: `${c.coilId} · ${c.materialGrade} (${toPersianDigits(c.thicknessMm)}mm)`,
                      sublabel: [
                        c.heatNumber ? `ذوب ${c.heatNumber}` : null,
                        c.supplierName || null,
                      ]
                        .filter(Boolean)
                        .join(' · ') || undefined,
                      badge: `مانده ${formatWeightKg(c.remainingWeightKg)}`,
                    }))}
                    value={selectedCoilForGenealogy}
                    onChange={val => handleLoadCoilGenealogy(val)}
                    placeholder="مشاهده شجره‌نامه کامل یک کلاف فیزیکی ورق..."
                    searchPlaceholder="جستجوی شماره کلاف، گرید یا قرارداد..."
                    allowClear
                  />
                </div>
              </div>
            </div>

            {traceError && (
              <FioriMessageStrip tone="error" compact>
                {traceError}
              </FioriMessageStrip>
            )}

            {coilGenealogy && (
              <div className="p-3 rounded-[var(--fiori-radius-md)] border border-[var(--fiori-info-border)] bg-[var(--fiori-info-bg)]/50 space-y-2.5">
                <div className="flex items-center justify-between flex-wrap gap-2">
                  <div className="text-xs font-bold text-[var(--fiori-text-primary)]">
                    شجره‌نامه کلاف <span className="fiori-ltr-code">{coilGenealogy.coil.coilId}</span> (
                    {coilGenealogy.coil.materialGrade})
                  </div>
                  <FioriObjectStatus
                    tone="info"
                    label={`وضعیت چرخه: ${coilGenealogy.lifecycleStatus}`}
                  />
                </div>
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-[11px] tabular-nums">
                  <div className="bg-[var(--fiori-bg-surface)] p-2 rounded-[var(--fiori-radius-sm)] border border-[var(--fiori-border-default)]">
                    <div className="text-[var(--fiori-text-secondary)]">وزن اولیه</div>
                    <div className="font-mono font-semibold">
                      {formatWeightKg(coilGenealogy.metrics.originalWeightKg)}
                    </div>
                  </div>
                  <div className="bg-[var(--fiori-bg-surface)] p-2 rounded-[var(--fiori-radius-sm)] border border-[var(--fiori-border-default)]">
                    <div className="text-[var(--fiori-text-secondary)]">جمع حواله</div>
                    <div className="font-mono font-semibold text-[var(--fiori-brand)]">
                      {formatWeightKg(coilGenealogy.metrics.totalIssuedKg)}
                    </div>
                  </div>
                  <div className="bg-[var(--fiori-bg-surface)] p-2 rounded-[var(--fiori-radius-sm)] border border-[var(--fiori-border-default)]">
                    <div className="text-[var(--fiori-text-secondary)]">ته‌کلاف برگشتی</div>
                    <div className="font-mono font-semibold text-[var(--fiori-positive)]">
                      {formatWeightKg(coilGenealogy.metrics.totalReturnedKg)}
                    </div>
                  </div>
                  <div className="bg-[var(--fiori-bg-surface)] p-2 rounded-[var(--fiori-radius-sm)] border border-[var(--fiori-border-default)]">
                    <div className="text-[var(--fiori-text-secondary)]">مانده فعلی</div>
                    <div className="font-mono font-bold text-[var(--fiori-text-primary)]">
                      {formatWeightKg(coilGenealogy.metrics.remainingWeightKg)}
                    </div>
                  </div>
                </div>
                <div className="text-[11px] text-[var(--fiori-text-secondary)]">
                  اسناد مرتبط ثبت‌شده ({toPersianDigits(coilGenealogy.relatedDocuments.length)} سند):
                </div>
                <div className="max-h-52 overflow-y-auto space-y-1">
                  {coilGenealogy.relatedDocuments.map(doc => (
                    <div
                      key={doc.id}
                      className="flex items-center justify-between bg-[var(--fiori-bg-surface)] px-2.5 py-1.5 rounded-[var(--fiori-radius-sm)] border border-[var(--fiori-border-default)] text-[11px]"
                    >
                      <span className="font-mono font-semibold text-[var(--fiori-text-primary)] fiori-ltr-code">
                        {doc.documentNumber}
                      </span>
                      <span className="text-[var(--fiori-text-secondary)]">{doc.documentType}</span>
                      <span className="font-mono text-[10px] text-[var(--fiori-text-muted)]">
                        {formatDateTime(doc.documentDate)}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {traceNodes && !coilGenealogy && (
              <div className="space-y-1.5 max-h-96 overflow-y-auto">
                {traceNodes.length === 0 ? (
                  <EmptyState
                    variant="SEARCH_NO_MATCH"
                    compact
                    title="سندی با این عبارت در زنجیره ردیابی یافت نشد"
                    description="شماره سند، کد کالا یا دستور ساخت دیگری را جستجو کنید."
                  />
                ) : (
                  traceNodes.map((node, idx) => (
                    <div
                      key={`${node.docNumber}-${idx}`}
                      className="p-2.5 rounded-[var(--fiori-radius-sm)] border border-[var(--fiori-border-subtle)] bg-[var(--fiori-bg-subtle)] flex items-start justify-between gap-2 text-xs"
                    >
                      <div className="space-y-0.5">
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <span className="font-mono font-semibold text-[var(--fiori-brand)] fiori-ltr-code">
                            {node.docNumber}
                          </span>
                          <FioriObjectStatus tone="neutral" label={node.stageLabel} size="sm" />
                          {node.movementType && (
                            <span className="font-mono text-[10px] text-[var(--fiori-text-secondary)]">
                              MvT {node.movementType}
                            </span>
                          )}
                        </div>
                        <div className="text-[11px] text-[var(--fiori-text-primary)]">{node.title}</div>
                      </div>
                      <span className="font-mono text-[10px] text-[var(--fiori-text-muted)] whitespace-nowrap">
                        {node.dateFa}
                      </span>
                    </div>
                  ))
                )}
              </div>
            )}

            {!traceNodes && !coilGenealogy && (
              <EmptyState
                variant="NO_DATA"
                compact
                title="برای ردیابی زنجیره اسناد جستجو کنید"
                description="شماره دستور ساخت (مثلاً MO-2026-004)، کد قطعه (مثلاً 623015) یا یک کلاف ورق را انتخاب کنید."
              />
            )}
          </div>
        </div>
      )}
    </FioriDynamicPage>
  );
};
