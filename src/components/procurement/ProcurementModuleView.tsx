import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Building2,
  CheckCircle2,
  ClipboardList,
  FileSpreadsheet,
  FileText,
  PackageCheck,
  Plus,
  Printer,
  RefreshCw,
  Scale,
  ShoppingCart,
  Trash2,
  Truck,
  XCircle,
  AlertTriangle,
  Award,
} from 'lucide-react';
import {
  FioriDataTable,
  FioriDialog,
  FioriIconTabBar,
  FioriKpiStrip,
  FioriMessageStrip,
  FioriObjectStatus,
  Code,
  DataStateView,
} from '../fiori/ui';
import type {
  ProcurementOverviewDto,
  PurchaseOrderDto,
  RequestForQuotationDto,
  SupplierCategory,
  SupplierDto,
  SupplierScorecardDto,
  SupplierStatus,
  ThreeWayMatchStatus,
  VendorInvoiceDto,
} from '../../types/procurement';
import { formatNumber, toPersianDigits } from '../../utils/formatters';
import { PurchaseOrderPrintModal } from './PurchaseOrderPrintModal';

type ProcurementSubTab = 'pos' | 'rfqs' | 'suppliers' | 'invoices' | 'scorecards';

interface ReferencePartOption {
  id: string;
  partNumber: string;
  name: string;
  category: string;
  leadTimeDays: number;
  unitId: string;
  unitCode: string;
}

interface ReferenceWarehouseOption {
  id: string;
  code: string;
  name: string;
  type: string;
}

interface ReferenceContractOption {
  id: string;
  contractNumber: string;
  title?: string | null;
  status: string;
}

interface ReferenceDataPayload {
  parts: ReferencePartOption[];
  warehouses: ReferenceWarehouseOption[];
  contracts: ReferenceContractOption[];
  units: Array<{ id: string; code: string; nameFa: string }>;
}

const SUPPLIER_CATEGORY_LABELS: Record<SupplierCategory, string> = {
  STEEL_MILL_SAPCO: 'فولادساز / ساپکو',
  FASTENERS: 'پیچ‌ومهره و اتصالات',
  SUBCONTRACT_SERVICE: 'خدمات پیمانکاری',
  GENERAL: 'عمومی و مصرفی',
};

const SUPPLIER_STATUS_META: Record<SupplierStatus, { label: string; tone: 'positive' | 'critical' | 'negative' }> = {
  ACTIVE: { label: 'فعال', tone: 'positive' },
  SUSPENDED: { label: 'تعلیق موقت', tone: 'critical' },
  BLACKLISTED: { label: 'مسدود (لیست سیاه)', tone: 'negative' },
};

const PO_STATUS_META: Record<string, { label: string; tone: 'neutral' | 'info' | 'critical' | 'positive' | 'negative' }> = {
  DRAFT: { label: 'پیش‌نویس', tone: 'neutral' },
  ISSUED: { label: 'صادرشده', tone: 'info' },
  PARTIALLY_RECEIVED: { label: 'دریافت جزئی', tone: 'critical' },
  RECEIVED: { label: 'تکمیل رسید', tone: 'positive' },
  CLOSED: { label: 'بسته‌شده', tone: 'positive' },
  CANCELLED: { label: 'ابطال‌شده', tone: 'negative' },
};

const RFQ_STATUS_META: Record<string, { label: string; tone: 'neutral' | 'info' | 'critical' | 'positive' | 'negative' }> = {
  DRAFT: { label: 'پیش‌نویس', tone: 'neutral' },
  SENT: { label: 'ارسال‌شده', tone: 'info' },
  EVALUATING: { label: 'در حال مقایسه پیشنهادها', tone: 'critical' },
  AWARDED: { label: 'واگذار و تبدیل به PO', tone: 'positive' },
  CANCELLED: { label: 'لغوشده', tone: 'negative' },
};

const THREE_WAY_META: Record<ThreeWayMatchStatus, { label: string; tone: 'neutral' | 'positive' | 'critical' | 'negative' | 'info' }> = {
  PENDING: { label: 'در انتظار فاکتور/رسید', tone: 'neutral' },
  MATCHED: { label: 'تطبیق کامل سه‌طرفه', tone: 'positive' },
  QTY_VARIANCE: { label: 'مغایرت تعدادی (GRN ≠ Inv)', tone: 'negative' },
  PRICE_VARIANCE: { label: 'مغایرت قیمتی (PO ≠ Inv)', tone: 'critical' },
  BOTH_VARIANCE: { label: 'مغایرت تعدادی و قیمتی', tone: 'negative' },
  OVERRIDDEN: { label: 'تایید استثنا با مجوز', tone: 'info' },
};

const INVOICE_STATUS_META: Record<string, { label: string; tone: 'neutral' | 'positive' | 'critical' | 'negative' | 'info' }> = {
  DRAFT: { label: 'پیش‌نویس', tone: 'neutral' },
  MATCHED: { label: 'تطبیق‌شده', tone: 'positive' },
  DISCREPANCY: { label: 'دارای مغایرت سه‌طرفه', tone: 'negative' },
  APPROVED_FOR_PAYMENT: { label: 'تاییدشده برای پرداخت', tone: 'info' },
  PAID: { label: 'تسویه‌شده (PAID)', tone: 'positive' },
  CANCELLED: { label: 'ابطال‌شده', tone: 'neutral' },
};

const todayIsoDate = () => new Date().toISOString().slice(0, 10);
const addDaysIsoDate = (days: number) => new Date(Date.now() + days * 86400_000).toISOString().slice(0, 10);

interface DraftPoLine {
  requisitionLineId?: string;
  partId: string;
  partLabel?: string;
  orderedQty: string;
  unitPriceToman: string;
  discountPercent: string;
  taxPercent: string;
  expectedDeliveryDate: string;
  materialContractId?: string;
}

export const ProcurementModuleView: React.FC = () => {
  const [activeTab, setActiveTab] = useState<ProcurementSubTab>('pos');
  const [overview, setOverview] = useState<ProcurementOverviewDto | null>(null);
  const [refData, setRefData] = useState<ReferenceDataPayload>({
    parts: [],
    warehouses: [],
    contracts: [],
    units: [],
  });
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ tone: 'success' | 'error' | 'warning'; text: string } | null>(null);

  // Print modal
  const [printingPo, setPrintingPo] = useState<PurchaseOrderDto | null>(null);

  // Supplier modal
  const [supplierDialogOpen, setSupplierDialogOpen] = useState(false);
  const [editingSupplier, setEditingSupplier] = useState<SupplierDto | null>(null);
  const [supName, setSupName] = useState('');
  const [supCode, setSupCode] = useState('');
  const [supNationalId, setSupNationalId] = useState('');
  const [supCategory, setSupCategory] = useState<SupplierCategory>('STEEL_MILL_SAPCO');
  const [supAllowedGrades, setSupAllowedGrades] = useState('ST14, DC01A, ST37');
  const [supPaymentTerms, setSupPaymentTerms] = useState('30');
  const [supQualityScore, setSupQualityScore] = useState('95');
  const [supStatus, setSupStatus] = useState<SupplierStatus>('ACTIVE');
  const [supContact, setSupContact] = useState('');
  const [supPhone, setSupPhone] = useState('');
  const [supAddress, setSupAddress] = useState('');
  const [savingSupplier, setSavingSupplier] = useState(false);

  // AVL Catalog inline form
  const [avlSupplierId, setAvlSupplierId] = useState('');
  const [avlPartId, setAvlPartId] = useState('');
  const [avlVendorCode, setAvlVendorCode] = useState('');
  const [avlMoq, setAvlMoq] = useState('100');
  const [avlLeadDays, setAvlLeadDays] = useState('10');
  const [avlPrice, setAvlPrice] = useState('52000');
  const [avlPreferred, setAvlPreferred] = useState(true);
  const [savingAvl, setSavingAvl] = useState(false);

  // Create PO modal (direct or from PR)
  const [poDialogOpen, setPoDialogOpen] = useState(false);
  const [poSupplierId, setPoSupplierId] = useState('');
  const [poRequisitionId, setPoRequisitionId] = useState<string | undefined>(undefined);
  const [poContractId, setPoContractId] = useState('');
  const [poExpectedDate, setPoExpectedDate] = useState(addDaysIsoDate(10));
  const [poPaymentDays, setPoPaymentDays] = useState('30');
  const [poDeliveryAddress, setPoDeliveryAddress] = useState('کارخانه کوثر پارس — انبار مرکزی');
  const [poNotes, setPoNotes] = useState('');
  const [poLines, setPoLines] = useState<DraftPoLine[]>([]);
  const [savingPo, setSavingPo] = useState(false);

  // Goods Receipt (GRN 101) modal
  const [grnPo, setGrnPo] = useState<PurchaseOrderDto | null>(null);
  const [grnWarehouseId, setGrnWarehouseId] = useState('');
  const [grnDate, setGrnDate] = useState(todayIsoDate());
  const [grnNotes, setGrnNotes] = useState('');
  const [grnLineInputs, setGrnLineInputs] = useState<
    Array<{
      purchaseOrderLineId: string;
      partNumber: string;
      partName: string;
      unitCode: string;
      remainingQty: number;
      quantity: string;
      lotNumber: string;
    }>
  >([]);
  const [postingGrn, setPostingGrn] = useState(false);

  // Cancel PO confirm modal
  const [cancellingPo, setCancellingPo] = useState<PurchaseOrderDto | null>(null);
  const [cancelReason, setCancelReason] = useState('');

  // RFQ modals
  const [rfqDialogOpen, setRfqDialogOpen] = useState(false);
  const [rfqTitle, setRfqTitle] = useState('');
  const [rfqRequisitionId, setRfqRequisitionId] = useState('');
  const [rfqClosingDate, setRfqClosingDate] = useState(addDaysIsoDate(5));
  const [rfqDirectPartId, setRfqDirectPartId] = useState('');
  const [rfqDirectQty, setRfqDirectQty] = useState('1000');
  const [savingRfq, setSavingRfq] = useState(false);

  const [quoteTarget, setQuoteTarget] = useState<{ rfq: RequestForQuotationDto; rfqLineId: string; partLabel: string } | null>(null);
  const [quoteSupplierId, setQuoteSupplierId] = useState('');
  const [quotePrice, setQuotePrice] = useState('');
  const [quoteLeadTime, setQuoteLeadTime] = useState('10');
  const [quotePaymentTerms, setQuotePaymentTerms] = useState('30');
  const [quoteNotes, setQuoteNotes] = useState('');
  const [savingQuote, setSavingQuote] = useState(false);

  const [awardRfq, setAwardRfq] = useState<RequestForQuotationDto | null>(null);
  const [awardSupplierId, setAwardSupplierId] = useState('');
  const [awardNotes, setAwardNotes] = useState('');
  const [awarding, setAwarding] = useState(false);

  // Vendor Invoice & 3-Way Match modal
  const [invoicePo, setInvoicePo] = useState<PurchaseOrderDto | null>(null);
  const [invNumber, setInvNumber] = useState('');
  const [invDate, setInvDate] = useState(todayIsoDate());
  const [invDueDate, setInvDueDate] = useState(addDaysIsoDate(30));
  const [invNotes, setInvNotes] = useState('');
  const [invLines, setInvLines] = useState<
    Array<{
      purchaseOrderLineId: string;
      partNumber: string;
      partName: string;
      poOrderedQty: number;
      grnReceivedQty: number;
      poUnitPriceToman: number;
      invoicedQty: string;
      invoicedUnitPriceToman: string;
      discountPercent: number;
      taxPercent: number;
    }>
  >([]);
  const [savingInvoice, setSavingInvoice] = useState(false);

  // Discrepancy payment override dialog
  const [overrideInvoice, setOverrideInvoice] = useState<{
    invoice: VendorInvoiceDto;
    targetStatus: 'APPROVED_FOR_PAYMENT' | 'PAID';
  } | null>(null);
  const [overrideReason, setOverrideReason] = useState('');

  const loadAll = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [ovRes, refRes] = await Promise.all([
        fetch('/api/procurement/overview').then(r => r.json()),
        fetch('/api/procurement/reference-data').then(r => r.json()),
      ]);
      if (!ovRes.success) {
        throw new Error(ovRes.error || 'خطا در بارگذاری اطلاعات تدارکات');
      }
      setOverview(ovRes.data);
      if (refRes?.success && refRes.data) {
        setRefData(refRes.data);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'خطای ارتباط با سرور تدارکات');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadAll();
  }, [loadAll]);

  const activeSuppliers = useMemo(
    () => (overview?.suppliers || []).filter(s => s.status === 'ACTIVE'),
    [overview?.suppliers],
  );

  // Lookup AVL price/leadtime helper when selecting supplier + part
  const findAvlEntry = useCallback(
    (supplierId: string, partId: string) =>
      (overview?.catalogs || []).find(c => c.supplierId === supplierId && c.partId === partId && c.active),
    [overview?.catalogs],
  );

  // ---------------- SUPPLIER HANDLERS ----------------
  const openCreateSupplier = () => {
    setEditingSupplier(null);
    setSupName('');
    setSupCode('');
    setSupNationalId('');
    setSupCategory('STEEL_MILL_SAPCO');
    setSupAllowedGrades('ST14, DC01A, ST37');
    setSupPaymentTerms('30');
    setSupQualityScore('95');
    setSupStatus('ACTIVE');
    setSupContact('');
    setSupPhone('');
    setSupAddress('');
    setSupplierDialogOpen(true);
  };

  const openEditSupplier = (s: SupplierDto) => {
    setEditingSupplier(s);
    setSupName(s.name);
    setSupCode(s.code);
    setSupNationalId(s.nationalOrEconomicId || '');
    setSupCategory(s.category);
    setSupAllowedGrades((s.allowedGrades || []).join(', '));
    setSupPaymentTerms(String(s.paymentTermsDays ?? 30));
    setSupQualityScore(String(s.qualityScore ?? 100));
    setSupStatus(s.status);
    setSupContact(s.contactPerson || '');
    setSupPhone(s.phone || '');
    setSupAddress(s.address || '');
    setSupplierDialogOpen(true);
  };

  const handleSaveSupplier = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingSupplier(true);
    setNotice(null);
    try {
      const payload = {
        ...(supCode.trim() ? { code: supCode.trim() } : {}),
        name: supName.trim(),
        nationalOrEconomicId: supNationalId.trim() || null,
        category: supCategory,
        allowedGrades: supAllowedGrades
          .split(',')
          .map(x => x.trim())
          .filter(Boolean),
        paymentTermsDays: Number(supPaymentTerms) || 30,
        qualityScore: Number(supQualityScore) || 100,
        status: supStatus,
        contactPerson: supContact.trim() || null,
        phone: supPhone.trim() || null,
        address: supAddress.trim() || null,
      };
      const url = editingSupplier ? `/api/procurement/suppliers/${editingSupplier.id}` : '/api/procurement/suppliers';
      const method = editingSupplier ? 'PATCH' : 'POST';
      const res = await fetch(url, {
        method,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const data = await res.json();
      if (!res.ok || !data.success) throw new Error(data.error || 'خطا در ذخیره تامین‌کننده');
      setNotice({ tone: 'success', text: data.message || 'اطلاعات تامین‌کننده ذخیره شد.' });
      setSupplierDialogOpen(false);
      await loadAll();
    } catch (err) {
      setNotice({ tone: 'error', text: err instanceof Error ? err.message : 'خطای ثبت تامین‌کننده' });
    } finally {
      setSavingSupplier(false);
    }
  };

  const handleSaveAvl = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!avlSupplierId || !avlPartId) return;
    setSavingAvl(true);
    setNotice(null);
    try {
      const res = await fetch('/api/procurement/catalog', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          supplierId: avlSupplierId,
          partId: avlPartId,
          vendorPartCode: avlVendorCode.trim() || null,
          moq: Number(avlMoq) || 1,
          contractLeadTimeDays: Number(avlLeadDays) || 7,
          baseUnitPriceToman: Number(avlPrice) || 0,
          isPreferred: avlPreferred,
          active: true,
        }),
      });
      const data = await res.json();
      if (!res.ok || !data.success) throw new Error(data.error || 'خطا در ذخیره کاتالوگ AVL');
      setNotice({ tone: 'success', text: data.message });
      setAvlVendorCode('');
      await loadAll();
    } catch (err) {
      setNotice({ tone: 'error', text: err instanceof Error ? err.message : 'خطا در ثبت کاتالوگ' });
    } finally {
      setSavingAvl(false);
    }
  };

  const handleDeleteAvl = async (id: string) => {
    setNotice(null);
    try {
      const res = await fetch(`/api/procurement/catalog/${id}`, { method: 'DELETE' });
      const data = await res.json();
      if (!res.ok || !data.success) throw new Error(data.error || 'حذف ناموفق بود');
      setNotice({ tone: 'success', text: data.message || 'ردیف کاتالوگ حذف شد.' });
      await loadAll();
    } catch (err) {
      setNotice({ tone: 'error', text: err instanceof Error ? err.message : 'خطا در حذف کاتالوگ' });
    }
  };

  // ---------------- PO CREATION (DIRECT OR FROM PR) ----------------
  const openCreateDirectPo = () => {
    const firstSup = activeSuppliers[0]?.id || '';
    const firstPart = refData.parts[0];
    const avl = firstSup && firstPart ? findAvlEntry(firstSup, firstPart.id) : undefined;
    setPoRequisitionId(undefined);
    setPoSupplierId(firstSup);
    setPoContractId('');
    setPoExpectedDate(addDaysIsoDate(avl?.contractLeadTimeDays || 10));
    setPoPaymentDays(String(activeSuppliers[0]?.paymentTermsDays ?? 30));
    setPoDeliveryAddress('کارخانه کوثر پارس — انبار مرکزی');
    setPoNotes('');
    setPoLines([
      {
        partId: firstPart?.id || '',
        orderedQty: '100',
        unitPriceToman: String(avl?.baseUnitPriceToman || 50000),
        discountPercent: '0',
        taxPercent: '10',
        expectedDeliveryDate: addDaysIsoDate(avl?.contractLeadTimeDays || 10),
      },
    ]);
    setPoDialogOpen(true);
  };

  const openConvertPrToPo = (pr: ProcurementOverviewDto['eligiblePrs'][number]) => {
    const firstSup = activeSuppliers[0]?.id || '';
    const remainingLines = pr.lines.filter(l => l.remainingToOrderNumber > 0);
    if (remainingLines.length === 0) {
      setNotice({ tone: 'warning', text: `تمام ردیف‌های درخواست خرید ${pr.prNumber} قبلاً سفارش‌گذاری شده‌اند.` });
      return;
    }
    setPoRequisitionId(pr.id);
    setPoSupplierId(firstSup);
    setPoContractId(remainingLines[0]?.materialContractId || '');
    setPoExpectedDate(remainingLines[0]?.requiredDate?.slice(0, 10) || addDaysIsoDate(10));
    setPoPaymentDays(String(activeSuppliers[0]?.paymentTermsDays ?? 30));
    setPoDeliveryAddress('کارخانه کوثر پارس — انبار مرکزی');
    setPoNotes(`صادرشده از درخواست خرید ${pr.prNumber}`);
    setPoLines(
      remainingLines.map(l => {
        const avl = firstSup ? findAvlEntry(firstSup, l.partId) : undefined;
        return {
          requisitionLineId: l.id,
          partId: l.partId,
          partLabel: `${l.partNumber} — ${l.partName} (${l.unitCode})`,
          orderedQty: String(l.remainingToOrderNumber),
          unitPriceToman: String(avl?.baseUnitPriceToman || 50000),
          discountPercent: '0',
          taxPercent: '10',
          expectedDeliveryDate: l.requiredDate?.slice(0, 10) || addDaysIsoDate(10),
          materialContractId: l.materialContractId || undefined,
        };
      }),
    );
    setPoDialogOpen(true);
  };

  const handleSubmitPo = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!poSupplierId || poLines.length === 0) return;
    setSavingPo(true);
    setNotice(null);
    try {
      const res = await fetch('/api/procurement/purchase-orders', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          supplierId: poSupplierId,
          requisitionId: poRequisitionId || null,
          materialContractId: poContractId || null,
          expectedDeliveryDate: poExpectedDate,
          paymentTermsDays: Number(poPaymentDays) || 30,
          deliveryAddress: poDeliveryAddress.trim(),
          notes: poNotes.trim() || null,
          lines: poLines.map(l => ({
            requisitionLineId: l.requisitionLineId || null,
            partId: l.partId,
            orderedQty: Number(l.orderedQty),
            unitPriceToman: Number(l.unitPriceToman),
            discountPercent: Number(l.discountPercent) || 0,
            taxPercent: Number(l.taxPercent) || 0,
            expectedDeliveryDate: l.expectedDeliveryDate || poExpectedDate,
            materialContractId: l.materialContractId || poContractId || null,
          })),
        }),
      });
      const data = await res.json();
      if (!res.ok || !data.success) throw new Error(data.error || 'خطا در صدور سفارش خرید');
      setNotice({ tone: 'success', text: data.message });
      setPoDialogOpen(false);
      await loadAll();
    } catch (err) {
      setNotice({ tone: 'error', text: err instanceof Error ? err.message : 'خطا در صدور PO' });
    } finally {
      setSavingPo(false);
    }
  };

  // ---------------- GOODS RECEIPT (GRN 101) ----------------
  const openGrnModal = (po: PurchaseOrderDto) => {
    const openLines = po.lines.filter(l => l.remainingQtyNumber > 0 && l.status !== 'CANCELLED');
    if (openLines.length === 0) {
      setNotice({ tone: 'warning', text: `تمامی اقلام سفارش خرید ${po.poNumber} قبلاً دریافت شده‌اند.` });
      return;
    }
    setGrnPo(po);
    setGrnWarehouseId(refData.warehouses[0]?.id || '');
    setGrnDate(todayIsoDate());
    setGrnNotes(`رسید انبار ۱۰۱ از ${po.poNumber} — ${po.supplierName}`);
    setGrnLineInputs(
      openLines.map(l => ({
        purchaseOrderLineId: l.id,
        partNumber: l.partNumber,
        partName: l.partName,
        unitCode: l.unitCode,
        remainingQty: l.remainingQtyNumber,
        quantity: String(l.remainingQtyNumber),
        lotNumber: '',
      })),
    );
  };

  const handleSubmitGrn = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!grnPo) return;
    const validLines = grnLineInputs.filter(l => Number(l.quantity) > 0);
    if (validLines.length === 0) {
      setNotice({ tone: 'error', text: 'حداقل یک ردیف با مقدار دریافتی بزرگ‌تر از صفر وارد کنید.' });
      return;
    }
    setPostingGrn(true);
    setNotice(null);
    try {
      const res = await fetch(`/api/procurement/purchase-orders/${grnPo.id}/goods-receipt`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          warehouseId: grnWarehouseId || undefined,
          documentDate: grnDate,
          notes: grnNotes.trim(),
          lines: validLines.map(l => ({
            purchaseOrderLineId: l.purchaseOrderLineId,
            quantity: Number(l.quantity),
            unit: l.unitCode,
            lotNumber: l.lotNumber.trim() || undefined,
          })),
        }),
      });
      const data = await res.json();
      if (!res.ok || !data.success) throw new Error(data.error || 'ثبت رسید انبار ناموفق بود');
      setNotice({ tone: 'success', text: data.message });
      setGrnPo(null);
      await loadAll();
    } catch (err) {
      setNotice({ tone: 'error', text: err instanceof Error ? err.message : 'خطا در ثبت رسید خرید' });
    } finally {
      setPostingGrn(false);
    }
  };

  const handleConfirmCancelPo = async () => {
    if (!cancellingPo) return;
    setNotice(null);
    try {
      const res = await fetch(`/api/procurement/purchase-orders/${cancellingPo.id}/cancel`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ reason: cancelReason.trim() || 'لغو توسط واحد تدارکات' }),
      });
      const data = await res.json();
      if (!res.ok || !data.success) throw new Error(data.error || 'ابطال PO ناموفق بود');
      setNotice({ tone: 'success', text: data.message });
      setCancellingPo(null);
      setCancelReason('');
      await loadAll();
    } catch (err) {
      setNotice({ tone: 'error', text: err instanceof Error ? err.message : 'خطا در ابطال PO' });
    }
  };

  // ---------------- RFQ HANDLERS ----------------
  const openCreateRfqFromPr = (pr?: ProcurementOverviewDto['eligiblePrs'][number]) => {
    setRfqRequisitionId(pr?.id || '');
    setRfqTitle(pr ? `استعلام قیمت درخواست خرید ${pr.prNumber}` : 'استعلام قیمت خرید مواد اولیه / قطعات');
    setRfqClosingDate(addDaysIsoDate(5));
    setRfqDirectPartId(refData.parts[0]?.id || '');
    setRfqDirectQty('1000');
    setRfqDialogOpen(true);
  };

  const handleSubmitRfq = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingRfq(true);
    setNotice(null);
    try {
      const payload = rfqRequisitionId
        ? { title: rfqTitle.trim(), requisitionId: rfqRequisitionId, closingDate: rfqClosingDate }
        : {
            title: rfqTitle.trim(),
            closingDate: rfqClosingDate,
            lines: [
              {
                partId: rfqDirectPartId,
                requestedQty: Number(rfqDirectQty) || 1,
                requiredDate: rfqClosingDate,
              },
            ],
          };
      const res = await fetch('/api/procurement/rfqs', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const data = await res.json();
      if (!res.ok || !data.success) throw new Error(data.error || 'خطا در ایجاد استعلام');
      setNotice({ tone: 'success', text: data.message });
      setRfqDialogOpen(false);
      setActiveTab('rfqs');
      await loadAll();
    } catch (err) {
      setNotice({ tone: 'error', text: err instanceof Error ? err.message : 'خطا در ایجاد RFQ' });
    } finally {
      setSavingRfq(false);
    }
  };

  const handleSubmitQuote = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!quoteTarget || !quoteSupplierId) return;
    setSavingQuote(true);
    setNotice(null);
    try {
      const res = await fetch(`/api/procurement/rfqs/${quoteTarget.rfq.id}/quotes`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          rfqLineId: quoteTarget.rfqLineId,
          supplierId: quoteSupplierId,
          quotedUnitPriceToman: Number(quotePrice),
          quotedLeadTimeDays: Number(quoteLeadTime) || 7,
          paymentTermsDays: Number(quotePaymentTerms) || 30,
          notes: quoteNotes.trim() || null,
        }),
      });
      const data = await res.json();
      if (!res.ok || !data.success) throw new Error(data.error || 'خطا در ثبت پیشنهاد قیمت');
      setNotice({ tone: 'success', text: data.message });
      setQuoteTarget(null);
      await loadAll();
    } catch (err) {
      setNotice({ tone: 'error', text: err instanceof Error ? err.message : 'خطا در ثبت پیشنهاد' });
    } finally {
      setSavingQuote(false);
    }
  };

  const handleAwardRfq = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!awardRfq || !awardSupplierId) return;
    setAwarding(true);
    setNotice(null);
    try {
      const res = await fetch(`/api/procurement/rfqs/${awardRfq.id}/award`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          supplierId: awardSupplierId,
          awardNotes: awardNotes.trim() || null,
          createPurchaseOrder: true,
        }),
      });
      const data = await res.json();
      if (!res.ok || !data.success) throw new Error(data.error || 'خطا در انتخاب برنده استعلام');
      setNotice({ tone: 'success', text: data.message });
      setAwardRfq(null);
      await loadAll();
    } catch (err) {
      setNotice({ tone: 'error', text: err instanceof Error ? err.message : 'خطا در واگذاری استعلام' });
    } finally {
      setAwarding(false);
    }
  };

  // ---------------- VENDOR INVOICE & 3-WAY MATCH ----------------
  const openCreateInvoiceModal = (po: PurchaseOrderDto) => {
    setInvoicePo(po);
    setInvNumber(`INV-${Date.now().toString().slice(-6)}`);
    setInvDate(todayIsoDate());
    setInvDueDate(addDaysIsoDate(po.paymentTermsDays || 30));
    setInvNotes('');
    setInvLines(
      po.lines
        .filter(l => l.status !== 'CANCELLED')
        .map(l => ({
          purchaseOrderLineId: l.id,
          partNumber: l.partNumber,
          partName: l.partName,
          poOrderedQty: l.orderedQtyNumber,
          grnReceivedQty: l.receivedQtyNumber,
          poUnitPriceToman: l.unitPriceToman,
          invoicedQty: String(l.receivedQtyNumber > 0 ? l.receivedQtyNumber : l.orderedQtyNumber),
          invoicedUnitPriceToman: String(l.unitPriceToman),
          discountPercent: l.discountPercent,
          taxPercent: l.taxPercent,
        })),
    );
  };

  const handleSubmitInvoice = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!invoicePo) return;
    setSavingInvoice(true);
    setNotice(null);
    try {
      const res = await fetch('/api/procurement/invoices', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          supplierId: invoicePo.supplierId,
          purchaseOrderId: invoicePo.id,
          invoiceNumber: invNumber.trim(),
          invoiceDate: invDate,
          dueDate: invDueDate,
          notes: invNotes.trim() || null,
          lines: invLines.map(l => ({
            purchaseOrderLineId: l.purchaseOrderLineId,
            invoicedQty: Number(l.invoicedQty),
            invoicedUnitPriceToman: Number(l.invoicedUnitPriceToman),
            discountPercent: l.discountPercent,
            taxPercent: l.taxPercent,
          })),
        }),
      });
      const data = await res.json();
      if (!res.ok || !data.success) throw new Error(data.error || 'خطا در ثبت صورتحساب و تطبیق سه‌طرفه');
      setNotice({
        tone: data.data?.status === 'DISCREPANCY' ? 'warning' : 'success',
        text: data.message,
      });
      setInvoicePo(null);
      setActiveTab('invoices');
      await loadAll();
    } catch (err) {
      setNotice({ tone: 'error', text: err instanceof Error ? err.message : 'خطا در ثبت صورتحساب' });
    } finally {
      setSavingInvoice(false);
    }
  };

  const handleUpdateInvoicePayment = async (
    inv: VendorInvoiceDto,
    targetStatus: 'APPROVED_FOR_PAYMENT' | 'PAID',
    reason?: string,
  ) => {
    if (inv.status === 'DISCREPANCY' && !reason) {
      setOverrideInvoice({ invoice: inv, targetStatus });
      setOverrideReason('');
      return;
    }
    setNotice(null);
    try {
      const res = await fetch(`/api/procurement/invoices/${inv.id}/payment`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          status: targetStatus,
          overrideReason: reason || undefined,
        }),
      });
      const data = await res.json();
      if (!res.ok || !data.success) throw new Error(data.error || 'تغییر وضعیت پرداخت ناموفق بود');
      setNotice({ tone: 'success', text: data.message });
      setOverrideInvoice(null);
      setOverrideReason('');
      await loadAll();
    } catch (err) {
      setNotice({ tone: 'error', text: err instanceof Error ? err.message : 'خطا در پرداخت صورتحساب' });
    }
  };

  // ---------------- MRP LEAD-TIME FEEDBACK ----------------
  const handleApplyLeadTimeToMrp = async (sc: SupplierScorecardDto) => {
    const daysToApply = sc.actualLeadTimeDays ?? sc.promisedLeadTimeDays;
    if (!daysToApply || daysToApply <= 0) {
      setNotice({ tone: 'warning', text: 'زمان تحویل واقعی برای این تامین‌کننده هنوز ثبت نشده است.' });
      return;
    }
    setNotice(null);
    try {
      const res = await fetch('/api/procurement/scorecards/apply-leadtime', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          supplierId: sc.supplierId,
          supplierCode: sc.supplierCode,
          actualLeadTimeDays: daysToApply,
          partIds: sc.linkedPartIds,
        }),
      });
      const data = await res.json();
      if (!res.ok || !data.success) throw new Error(data.error || 'به‌روزرسانی Lead Time در MRP ناموفق بود');
      setNotice({ tone: 'success', text: data.message });
      await loadAll();
    } catch (err) {
      setNotice({ tone: 'error', text: err instanceof Error ? err.message : 'خطا در اعمال Lead Time به MRP' });
    }
  };

  return (
    <div dir="rtl" className="space-y-4">
      {/* Top Action Header */}
      <div className="fiori-card p-4 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-base font-bold text-[var(--fiori-text-primary)] flex items-center gap-2">
            <ShoppingCart className="w-4 h-4 text-[var(--fiori-brand)]" />
            مدیریت تدارکات، خرید و زنجیره تامین (SAP MM Purchasing)
          </h2>
          <p className="text-xs text-[var(--fiori-text-secondary)] mt-0.5">
            تامین‌کنندگان و AVL، استعلام قیمت چندفروشنده‌ای (RFQ)، صدور سفارش خرید رسمی (PO)، رسید انبار ۱۰۱، تطبیق سه‌طرفه و OTIF واقعی
          </p>
        </div>
        <div className="flex items-center gap-2 flex-wrap">
          <button
            type="button"
            onClick={openCreateSupplier}
            className="sap-btn-default px-3 py-1.5 text-xs inline-flex items-center gap-1.5 cursor-pointer"
          >
            <Building2 className="w-3.5 h-3.5" />
            <span>تامین‌کننده جدید</span>
          </button>
          <button
            type="button"
            onClick={() => openCreateRfqFromPr()}
            className="sap-btn-default px-3 py-1.5 text-xs inline-flex items-center gap-1.5 cursor-pointer"
          >
            <Scale className="w-3.5 h-3.5" />
            <span>استعلام قیمت (RFQ)</span>
          </button>
          <button
            type="button"
            onClick={openCreateDirectPo}
            className="sap-btn-emphasized px-3 py-1.5 text-xs inline-flex items-center gap-1.5 cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>صدور سفارش خرید (PO)</span>
          </button>
          <button
            type="button"
            onClick={loadAll}
            disabled={loading}
            className="sap-btn-default p-1.5 text-xs cursor-pointer"
            title="بروزرسانی اطلاعات تدارکات"
          >
            <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
          </button>
        </div>
      </div>

      {notice && (
        <FioriMessageStrip
          tone={notice.tone === 'success' ? 'success' : notice.tone === 'warning' ? 'warning' : 'error'}
          onClose={() => setNotice(null)}
        >
          {notice.text}
        </FioriMessageStrip>
      )}

      <DataStateView
        loading={loading && !overview}
        error={error}
        onRetry={loadAll}
        isEmpty={!loading && !error && !overview}
        emptyTitle="داده‌ای در ماژول تدارکات یافت نشد"
      >
        {overview && (
          <div className="space-y-4">
            {/* Fiori Executive KPI Strip */}
            <FioriKpiStrip
              items={[
                {
                  id: 'mm-suppliers',
                  label: 'تامین‌کنندگان فعال',
                  value: formatNumber(overview.kpis.activeSuppliersCount),
                  tone: 'brand',
                },
                {
                  id: 'mm-prs',
                  label: 'درخواست خرید آماده تبدیل (PR)',
                  value: formatNumber(overview.kpis.openPrsCount),
                  tone: overview.kpis.openPrsCount > 0 ? 'critical' : 'neutral',
                },
                {
                  id: 'mm-pos',
                  label: 'سفارش‌های خرید باز (PO)',
                  value: formatNumber(overview.kpis.openPosCount),
                  tone: 'info',
                },
                {
                  id: 'mm-discrepancy',
                  label: 'مغایرت تطبیق سه‌طرفه',
                  value: formatNumber(overview.kpis.discrepancyMatchesCount),
                  tone: overview.kpis.discrepancyMatchesCount > 0 ? 'negative' : 'positive',
                },
                {
                  id: 'mm-unpaid',
                  label: 'تعهدات پرداخت‌نشده',
                  value: `${formatNumber(overview.kpis.unpaidCommitmentsToman)} ت`,
                  tone: 'critical',
                },
                {
                  id: 'mm-otif',
                  label: 'میانگین OTIF واقعی',
                  value:
                    overview.kpis.avgSupplierOtifPct !== null
                      ? `${toPersianDigits(overview.kpis.avgSupplierOtifPct)}٪`
                      : 'بدون رسید',
                  tone:
                    overview.kpis.avgSupplierOtifPct === null
                      ? 'neutral'
                      : overview.kpis.avgSupplierOtifPct >= 90
                        ? 'positive'
                        : 'critical',
                },
              ]}
            />

            {/* Sub-Tab Navigation */}
            <div className="fiori-card overflow-hidden">
              <FioriIconTabBar
                ariaLabel="تب‌های ماژول تدارکات و خرید"
                activeTab={activeTab}
                onChange={id => setActiveTab(id as ProcurementSubTab)}
                tabs={[
                  {
                    id: 'pos',
                    label: 'سفارش‌های خرید (PO) و تبدیل PR',
                    count: overview.purchaseOrders.length,
                  },
                  {
                    id: 'rfqs',
                    label: 'استعلام قیمت (RFQ)',
                    count: overview.rfqs.length,
                  },
                  {
                    id: 'suppliers',
                    label: 'تامین‌کنندگان و کاتالوگ (AVL)',
                    count: overview.suppliers.length,
                  },
                  {
                    id: 'invoices',
                    label: 'صورتحساب و تطبیق سه‌طرفه',
                    count: overview.vendorInvoices.length,
                  },
                  {
                    id: 'scorecards',
                    label: 'کارت امتیاز OTIF و MRP',
                    count: overview.scorecards.length,
                  },
                ]}
              />
            </div>

            {/* ================================================================= */}
            {/* TAB 1: PURCHASE ORDERS & APPROVED PR CONVERSION                   */}
            {/* ================================================================= */}
            {activeTab === 'pos' && (
              <div className="space-y-4">
                {overview.eligiblePrs.length > 0 && (
                  <div className="fiori-card p-4 space-y-2.5">
                    <div className="flex items-center justify-between">
                      <h3 className="text-xs font-bold text-[var(--fiori-text-primary)] flex items-center gap-1.5">
                        <ClipboardList className="w-4 h-4 text-[var(--fiori-brand)]" />
                        درخواست‌های خرید تاییدشده (PR) آماده تبدیل به استعلام یا سفارش خرید
                      </h3>
                      <span className="text-[11px] text-[var(--fiori-text-secondary)]">
                        {toPersianDigits(overview.eligiblePrs.length)} درخواست باز
                      </span>
                    </div>
                    <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-2.5">
                      {overview.eligiblePrs.slice(0, 6).map(pr => {
                        const totalRem = pr.lines.reduce((s, l) => s + l.remainingToOrderNumber, 0);
                        return (
                          <div
                            key={pr.id}
                            className="border border-[var(--fiori-border-default)] rounded-[var(--fiori-radius-sm)] p-3 bg-[var(--fiori-bg-subtle)] flex flex-col justify-between gap-2"
                          >
                            <div className="flex items-start justify-between gap-2">
                              <div>
                                <Code value={pr.prNumber} />
                                <div className="text-[11px] text-[var(--fiori-text-secondary)] mt-0.5">
                                  ثبت: {toPersianDigits(pr.createdAtJalali)} • {toPersianDigits(pr.lines.length)} ردیف
                                </div>
                              </div>
                              <FioriObjectStatus
                                tone={totalRem > 0 ? 'critical' : 'positive'}
                                label={totalRem > 0 ? `مانده: ${formatNumber(totalRem)}` : 'سفارش‌گذاری کامل'}
                              />
                            </div>
                            <div className="text-[11px] text-[var(--fiori-text-primary)] truncate">
                              {pr.lines[0]?.partNumber} — {pr.lines[0]?.partName}
                              {pr.lines.length > 1 ? ` (+${toPersianDigits(pr.lines.length - 1)} قلم دیگر)` : ''}
                            </div>
                            <div className="flex items-center gap-1.5 pt-1">
                              <button
                                type="button"
                                disabled={totalRem <= 0}
                                onClick={() => openConvertPrToPo(pr)}
                                className="sap-btn-emphasized flex-1 py-1 text-[11px] cursor-pointer disabled:opacity-40"
                              >
                                تبدیل مستقیم به PO
                              </button>
                              <button
                                type="button"
                                onClick={() => openCreateRfqFromPr(pr)}
                                className="sap-btn-default px-2.5 py-1 text-[11px] cursor-pointer"
                              >
                                استعلام RFQ
                              </button>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )}

                <FioriDataTable
                  viewId="mm-purchase-orders"
                  exportFileName="sap-mm-purchase-orders"
                  enableViewControls
                  data={overview.purchaseOrders}
                  rowKey={r => r.id}
                  emptyState={
                    <div className="py-8 text-center text-xs text-[var(--fiori-text-secondary)]">
                      سفارش خریدی ثبت نشده است. از دکمه «صدور سفارش خرید (PO)» یا تبدیل PR تاییدشده استفاده کنید.
                    </div>
                  }
                  columns={[
                    {
                      key: 'poNumber',
                      header: 'شماره PO',
                      render: r => (
                        <div>
                          <Code value={r.poNumber} />
                          {r.prNumber && (
                            <div className="text-[10px] text-[var(--fiori-text-secondary)] mt-0.5">
                              PR: {r.prNumber}
                            </div>
                          )}
                        </div>
                      ),
                    },
                    {
                      key: 'supplier',
                      header: 'تامین‌کننده',
                      render: r => (
                        <div>
                          <div className="font-semibold text-xs">{r.supplierName}</div>
                          <div className="text-[10px] text-[var(--fiori-text-secondary)]">{r.supplierCode}</div>
                        </div>
                      ),
                    },
                    {
                      key: 'items',
                      header: 'اقلام سفارش',
                      render: r => (
                        <div className="text-xs">
                          <div className="font-medium truncate max-w-[200px]">
                            {r.lines[0]?.partName || '—'}
                          </div>
                          <div className="text-[10px] text-[var(--fiori-text-secondary)] tabular-nums">
                            {toPersianDigits(r.lines.length)} ردیف • {r.lines[0]?.partNumber || ''}
                          </div>
                        </div>
                      ),
                    },
                    {
                      key: 'dates',
                      header: 'صدور / موعد تحویل',
                      align: 'center',
                      render: r => (
                        <div className="text-[11px] tabular-nums">
                          <div>{toPersianDigits(r.orderDateJalali)}</div>
                          <div className="text-[var(--fiori-text-secondary)]">
                            تحویل: {toPersianDigits(r.expectedDeliveryDateJalali)}
                          </div>
                        </div>
                      ),
                    },
                    {
                      key: 'progress',
                      header: 'دریافت انبار (GRN)',
                      align: 'center',
                      render: r => {
                        const pct =
                          r.totalOrderedQty > 0
                            ? Math.min(100, Math.round((r.totalReceivedQty / r.totalOrderedQty) * 100))
                            : 0;
                        return (
                          <div className="min-w-[110px] space-y-1">
                            <div className="text-[11px] tabular-nums">
                              <strong>{formatNumber(r.totalReceivedQty)}</strong> / {formatNumber(r.totalOrderedQty)}
                            </div>
                            <div className="w-full h-1.5 bg-[var(--fiori-bg-subtle)] rounded overflow-hidden">
                              <div
                                className="h-full bg-[var(--fiori-brand)]"
                                style={{ width: `${pct}%` }}
                              />
                            </div>
                          </div>
                        );
                      },
                    },
                    {
                      key: 'total',
                      header: 'مبلغ کل (تومان)',
                      align: 'left',
                      render: r => (
                        <span className="font-semibold text-xs tabular-nums">
                          {formatNumber(r.grandTotalToman)}
                        </span>
                      ),
                    },
                    {
                      key: 'status',
                      header: 'وضعیت / تطبیق',
                      align: 'center',
                      render: r => (
                        <div className="flex flex-col items-center gap-1">
                          <FioriObjectStatus
                            tone={PO_STATUS_META[r.status]?.tone || 'neutral'}
                            label={PO_STATUS_META[r.status]?.label || r.status}
                          />
                          <span className="text-[10px] text-[var(--fiori-text-secondary)]">
                            {THREE_WAY_META[r.threeWaySummaryStatus]?.label}
                          </span>
                        </div>
                      ),
                    },
                    {
                      key: 'actions',
                      header: 'عملیات',
                      render: r => (
                        <div className="flex items-center gap-1 flex-wrap">
                          {r.status !== 'CANCELLED' && r.status !== 'RECEIVED' && r.status !== 'CLOSED' && (
                            <button
                              type="button"
                              onClick={() => openGrnModal(r)}
                              className="sap-btn-emphasized px-2 py-1 text-[11px] inline-flex items-center gap-1 cursor-pointer whitespace-nowrap"
                              title="ثبت رسید واقعی انبار (حرکت ۱۰۱)"
                            >
                              <PackageCheck className="w-3 h-3" />
                              <span>رسید ۱۰۱</span>
                            </button>
                          )}
                          {r.status !== 'CANCELLED' && (
                            <button
                              type="button"
                              onClick={() => openCreateInvoiceModal(r)}
                              className="sap-btn-default px-2 py-1 text-[11px] inline-flex items-center gap-1 cursor-pointer whitespace-nowrap"
                              title="ثبت فاکتور فروشنده و تطبیق سه‌طرفه"
                            >
                              <FileSpreadsheet className="w-3 h-3" />
                              <span>فاکتور</span>
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => setPrintingPo(r)}
                            className="sap-btn-default px-2 py-1 text-[11px] inline-flex items-center gap-1 cursor-pointer whitespace-nowrap"
                            title="چاپ رسمی A4 سفارش خرید"
                          >
                            <Printer className="w-3 h-3" />
                            <span>A4</span>
                          </button>
                          {r.totalReceivedQty === 0 && r.status !== 'CANCELLED' && (
                            <button
                              type="button"
                              onClick={() => setCancellingPo(r)}
                              className="sap-btn-default px-2 py-1 text-[11px] text-[var(--fiori-negative)] cursor-pointer"
                              title="ابطال سفارش خرید"
                            >
                              <XCircle className="w-3.5 h-3.5" />
                            </button>
                          )}
                        </div>
                      ),
                    },
                  ]}
                />
              </div>
            )}

            {/* ================================================================= */}
            {/* TAB 2: REQUEST FOR QUOTATION (RFQ) & MULTI-VENDOR COMPARISON      */}
            {/* ================================================================= */}
            {activeTab === 'rfqs' && (
              <div className="space-y-4">
                {overview.rfqs.length === 0 ? (
                  <div className="fiori-card p-8 text-center space-y-2">
                    <Scale className="w-8 h-8 mx-auto text-[var(--fiori-text-muted)]" />
                    <div className="text-sm font-semibold">هیچ استعلام قیمتی (RFQ) ثبت نشده است</div>
                    <p className="text-xs text-[var(--fiori-text-secondary)]">
                      برای مقایسه قیمت و زمان تحویل چند تامین‌کننده، استعلام جدید ایجاد کنید.
                    </p>
                    <button
                      type="button"
                      onClick={() => openCreateRfqFromPr()}
                      className="sap-btn-emphasized px-3.5 py-1.5 text-xs cursor-pointer mt-2"
                    >
                      ایجاد اولین استعلام قیمت
                    </button>
                  </div>
                ) : (
                  overview.rfqs.map(rfq => (
                    <div key={rfq.id} className="fiori-card p-4 space-y-3">
                      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--fiori-border-subtle)] pb-2.5">
                        <div className="space-y-0.5">
                          <div className="flex items-center gap-2 flex-wrap">
                            <Code value={rfq.rfqNumber} />
                            <h3 className="text-sm font-bold text-[var(--fiori-text-primary)]">{rfq.title}</h3>
                            <FioriObjectStatus
                              tone={RFQ_STATUS_META[rfq.status]?.tone || 'neutral'}
                              label={RFQ_STATUS_META[rfq.status]?.label || rfq.status}
                            />
                          </div>
                          <div className="text-[11px] text-[var(--fiori-text-secondary)] tabular-nums">
                            مهلت پاسخ: {toPersianDigits(rfq.closingDateJalali)}
                            {rfq.prNumber ? ` • مرجع PR: ${rfq.prNumber}` : ''}
                            {rfq.awardedSupplierName ? ` • برنده: ${rfq.awardedSupplierName}` : ''}
                            {rfq.linkedPoNumbers.length > 0 ? ` • PO صادرشده: ${rfq.linkedPoNumbers.join(', ')}` : ''}
                          </div>
                        </div>

                        {rfq.status !== 'AWARDED' && rfq.status !== 'CANCELLED' && rfq.quotesCount > 0 && (
                          <button
                            type="button"
                            onClick={() => {
                              setAwardRfq(rfq);
                              const firstQuoteSup = rfq.lines[0]?.quotes[0]?.supplierId || activeSuppliers[0]?.id || '';
                              setAwardSupplierId(firstQuoteSup);
                              setAwardNotes('');
                            }}
                            className="sap-btn-emphasized px-3 py-1.5 text-xs inline-flex items-center gap-1.5 cursor-pointer"
                          >
                            <Award className="w-3.5 h-3.5" />
                            <span>انتخاب برنده و صدور PO</span>
                          </button>
                        )}
                      </div>

                      <div className="space-y-2.5">
                        {rfq.lines.map(line => {
                          const minPrice =
                            line.quotes.length > 0
                              ? Math.min(...line.quotes.map(q => q.quotedUnitPriceToman))
                              : null;
                          return (
                            <div
                              key={line.id}
                              className="border border-[var(--fiori-border-default)] rounded-[var(--fiori-radius-sm)] p-3 space-y-2"
                            >
                              <div className="flex flex-wrap items-center justify-between gap-2">
                                <div className="text-xs">
                                  <span className="font-bold text-[var(--fiori-text-primary)]">
                                    ردیف {toPersianDigits(line.lineNumber)}: {line.partName}
                                  </span>{' '}
                                  <Code value={line.partNumber} />
                                  <span className="text-[var(--fiori-text-secondary)] mr-2 tabular-nums">
                                    مقدار: <strong>{formatNumber(line.requestedQtyNumber)}</strong> {line.unitCode} • نیاز: {toPersianDigits(line.requiredDateJalali)}
                                  </span>
                                </div>
                                {rfq.status !== 'AWARDED' && rfq.status !== 'CANCELLED' && (
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setQuoteTarget({
                                        rfq,
                                        rfqLineId: line.id,
                                        partLabel: `${line.partNumber} — ${line.partName}`,
                                      });
                                      setQuoteSupplierId(activeSuppliers[0]?.id || '');
                                      setQuotePrice('');
                                      setQuoteLeadTime('10');
                                      setQuotePaymentTerms('30');
                                      setQuoteNotes('');
                                    }}
                                    className="sap-btn-default px-2.5 py-1 text-[11px] cursor-pointer"
                                  >
                                    + ثبت پیشنهاد فروشنده
                                  </button>
                                )}
                              </div>

                              {line.quotes.length === 0 ? (
                                <div className="text-[11px] text-[var(--fiori-text-muted)]">
                                  هنوز پیشنهاد قیمتی برای این ردیف ثبت نشده است.
                                </div>
                              ) : (
                                <div className="overflow-x-auto">
                                  <table className="w-full text-xs border-collapse">
                                    <thead>
                                      <tr className="bg-[var(--fiori-bg-subtle)] text-[var(--fiori-text-secondary)] text-[11px]">
                                        <th className="py-1.5 px-2 text-right">تامین‌کننده</th>
                                        <th className="py-1.5 px-2 text-center">قیمت واحد (تومان)</th>
                                        <th className="py-1.5 px-2 text-center">جمع پیشنهادی</th>
                                        <th className="py-1.5 px-2 text-center">زمان تحویل</th>
                                        <th className="py-1.5 px-2 text-center">شرایط پرداخت</th>
                                        <th className="py-1.5 px-2 text-center">نتیجه</th>
                                      </tr>
                                    </thead>
                                    <tbody>
                                      {line.quotes.map(q => {
                                        const isBestPrice = minPrice !== null && q.quotedUnitPriceToman === minPrice;
                                        return (
                                          <tr
                                            key={q.id}
                                            className="border-t border-[var(--fiori-border-subtle)] tabular-nums"
                                          >
                                            <td className="py-1.5 px-2 font-semibold">
                                              {q.supplierName} <span className="text-[10px] text-[var(--fiori-text-secondary)]">({q.supplierCode})</span>
                                            </td>
                                            <td className="py-1.5 px-2 text-center font-semibold">
                                              {formatNumber(q.quotedUnitPriceToman)}
                                            </td>
                                            <td className="py-1.5 px-2 text-center">
                                              {formatNumber(Math.round(q.quotedUnitPriceToman * line.requestedQtyNumber))}
                                            </td>
                                            <td className="py-1.5 px-2 text-center">
                                              {toPersianDigits(q.quotedLeadTimeDays)} روز
                                            </td>
                                            <td className="py-1.5 px-2 text-center">
                                              {q.paymentTermsDays ? `${toPersianDigits(q.paymentTermsDays)} روز` : '—'}
                                            </td>
                                            <td className="py-1.5 px-2 text-center">
                                              {q.isWinner ? (
                                                <FioriObjectStatus tone="positive" label="برنده استعلام" />
                                              ) : isBestPrice ? (
                                                <FioriObjectStatus tone="info" label="کمترین قیمت" />
                                              ) : (
                                                <span className="text-[11px] text-[var(--fiori-text-muted)]">ثبت‌شده</span>
                                              )}
                                            </td>
                                          </tr>
                                        );
                                      })}
                                    </tbody>
                                  </table>
                                </div>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  ))
                )}
              </div>
            )}

            {/* ================================================================= */}
            {/* TAB 3: SUPPLIERS & APPROVED VENDOR LIST (AVL CATALOG)             */}
            {/* ================================================================= */}
            {activeTab === 'suppliers' && (
              <div className="space-y-4">
                <FioriDataTable
                  viewId="mm-suppliers"
                  exportFileName="sap-mm-suppliers"
                  enableViewControls
                  data={overview.suppliers}
                  rowKey={r => r.id}
                  emptyState={
                    <div className="py-6 text-center text-xs text-[var(--fiori-text-secondary)]">
                      تامین‌کننده‌ای تعریف نشده است.
                    </div>
                  }
                  columns={[
                    { key: 'code', header: 'کد تامین‌کننده', render: r => <Code value={r.code} /> },
                    {
                      key: 'name',
                      header: 'نام تامین‌کننده',
                      render: r => (
                        <div>
                          <div className="font-semibold text-xs">{r.name}</div>
                          {r.nationalOrEconomicId && (
                            <div className="text-[10px] text-[var(--fiori-text-secondary)] tabular-nums">
                              شناسه اقتصادی: {toPersianDigits(r.nationalOrEconomicId)}
                            </div>
                          )}
                        </div>
                      ),
                    },
                    {
                      key: 'category',
                      header: 'حوزه تامین',
                      render: r => <span className="text-xs">{SUPPLIER_CATEGORY_LABELS[r.category]}</span>,
                    },
                    {
                      key: 'grades',
                      header: 'گریدهای مجاز',
                      render: r => (
                        <span className="text-[11px] font-mono" dir="ltr">
                          {r.allowedGrades.length > 0 ? r.allowedGrades.join(', ') : '—'}
                        </span>
                      ),
                    },
                    {
                      key: 'score',
                      header: 'امتیاز کیفی / OTIF',
                      align: 'center',
                      render: r => (
                        <span className="tabular-nums text-xs">
                          کیفی: <strong>{toPersianDigits(r.qualityScore)}</strong>
                          {r.otifScore !== null ? ` • OTIF: ${toPersianDigits(r.otifScore)}٪` : ''}
                        </span>
                      ),
                    },
                    {
                      key: 'status',
                      header: 'وضعیت',
                      align: 'center',
                      render: r => (
                        <FioriObjectStatus
                          tone={SUPPLIER_STATUS_META[r.status].tone}
                          label={SUPPLIER_STATUS_META[r.status].label}
                        />
                      ),
                    },
                    {
                      key: 'edit',
                      header: 'عملیات',
                      render: r => (
                        <button
                          type="button"
                          onClick={() => openEditSupplier(r)}
                          className="sap-btn-default px-2.5 py-1 text-[11px] cursor-pointer"
                        >
                          ویرایش
                        </button>
                      ),
                    },
                  ]}
                />

                {/* AVL Catalog Management */}
                <div className="fiori-card p-4 space-y-3">
                  <h3 className="text-sm font-bold text-[var(--fiori-text-primary)]">
                    کاتالوگ تامین‌کنندگان مجاز به ازای هر کالا (Approved Vendor List / AVL)
                  </h3>
                  <form onSubmit={handleSaveAvl} className="grid grid-cols-1 md:grid-cols-12 gap-2.5 items-end">
                    <div className="md:col-span-3">
                      <label className="block text-[11px] font-semibold mb-1">تامین‌کننده</label>
                      <select
                        value={avlSupplierId}
                        onChange={e => setAvlSupplierId(e.target.value)}
                        required
                        className="fiori-input w-full h-8 text-xs"
                      >
                        <option value="">انتخاب تامین‌کننده...</option>
                        {overview.suppliers.map(s => (
                          <option key={s.id} value={s.id}>
                            {s.code} — {s.name}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div className="md:col-span-3">
                      <label className="block text-[11px] font-semibold mb-1">قطعه / ماده اولیه (Part)</label>
                      <select
                        value={avlPartId}
                        onChange={e => setAvlPartId(e.target.value)}
                        required
                        className="fiori-input w-full h-8 text-xs"
                      >
                        <option value="">انتخاب قطعه...</option>
                        {refData.parts.map(p => (
                          <option key={p.id} value={p.id}>
                            {p.partNumber} — {p.name}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div className="md:col-span-1">
                      <label className="block text-[11px] font-semibold mb-1">کد فروشنده</label>
                      <input
                        value={avlVendorCode}
                        onChange={e => setAvlVendorCode(e.target.value)}
                        className="fiori-input w-full h-8 text-xs"
                        dir="ltr"
                      />
                    </div>
                    <div className="md:col-span-1">
                      <label className="block text-[11px] font-semibold mb-1">MOQ</label>
                      <input
                        type="number"
                        min={0.001}
                        step="any"
                        value={avlMoq}
                        onChange={e => setAvlMoq(e.target.value)}
                        required
                        className="fiori-input w-full h-8 text-xs tabular-nums"
                      />
                    </div>
                    <div className="md:col-span-1">
                      <label className="block text-[11px] font-semibold mb-1">Lead (روز)</label>
                      <input
                        type="number"
                        min={1}
                        value={avlLeadDays}
                        onChange={e => setAvlLeadDays(e.target.value)}
                        required
                        className="fiori-input w-full h-8 text-xs tabular-nums"
                      />
                    </div>
                    <div className="md:col-span-2">
                      <label className="block text-[11px] font-semibold mb-1">قیمت پایه (تومان)</label>
                      <input
                        type="number"
                        min={0}
                        value={avlPrice}
                        onChange={e => setAvlPrice(e.target.value)}
                        required
                        className="fiori-input w-full h-8 text-xs tabular-nums"
                      />
                    </div>
                    <div className="md:col-span-1">
                      <button
                        type="submit"
                        disabled={savingAvl}
                        className="sap-btn-emphasized w-full h-8 text-xs cursor-pointer disabled:opacity-50"
                      >
                        {savingAvl ? '...' : 'ذخیره AVL'}
                      </button>
                    </div>
                  </form>

                  <FioriDataTable
                    viewId="mm-avl-catalog"
                    exportFileName="sap-mm-avl-catalog"
                    data={overview.catalogs}
                    rowKey={r => r.id}
                    emptyState={
                      <div className="py-6 text-center text-xs text-[var(--fiori-text-secondary)]">
                        ردیف کاتالوگی تعریف نشده است.
                      </div>
                    }
                    columns={[
                      { key: 'sup', header: 'تامین‌کننده', render: r => <span className="font-semibold text-xs">{r.supplierName}</span> },
                      {
                        key: 'part',
                        header: 'قطعه',
                        render: r => (
                          <div>
                            <Code value={r.partNumber} /> <span className="text-xs mr-1">{r.partName}</span>
                          </div>
                        ),
                      },
                      { key: 'vc', header: 'کد نزد فروشنده', render: r => <span className="font-mono text-xs">{r.vendorPartCode || '—'}</span> },
                      { key: 'moq', header: 'حداقل سفارش (MOQ)', align: 'center', render: r => <span className="tabular-nums text-xs">{formatNumber(r.moqNumber)} {r.unitCode}</span> },
                      { key: 'lt', header: 'Lead Time قراردادی', align: 'center', render: r => <span className="tabular-nums text-xs">{toPersianDigits(r.contractLeadTimeDays)} روز</span> },
                      { key: 'price', header: 'قیمت پایه (تومان)', align: 'left', render: r => <span className="tabular-nums font-semibold text-xs">{formatNumber(r.baseUnitPriceToman)}</span> },
                      {
                        key: 'del',
                        header: 'حذف',
                        align: 'center',
                        render: r => (
                          <button
                            type="button"
                            onClick={() => handleDeleteAvl(r.id)}
                            className="p-1 text-[var(--fiori-negative)] hover:bg-[var(--fiori-bg-hover)] rounded cursor-pointer"
                            title="حذف از کاتالوگ"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        ),
                      },
                    ]}
                  />
                </div>
              </div>
            )}

            {/* ================================================================= */}
            {/* TAB 4: VENDOR INVOICES & 3-WAY MATCH (MIRO)                       */}
            {/* ================================================================= */}
            {activeTab === 'invoices' && (
              <div className="space-y-4">
                <FioriDataTable
                  viewId="mm-vendor-invoices"
                  exportFileName="sap-mm-vendor-invoices"
                  enableViewControls
                  data={overview.vendorInvoices}
                  rowKey={r => r.id}
                  emptyState={
                    <div className="py-8 text-center text-xs text-[var(--fiori-text-secondary)]">
                      صورتحسابی ثبت نشده است. از تب «سفارش‌های خرید (PO)» روی دکمه «فاکتور» هر سفارش کلیک کنید.
                    </div>
                  }
                  columns={[
                    {
                      key: 'voucher',
                      header: 'سند / شماره فاکتور',
                      render: r => (
                        <div>
                          <Code value={r.internalVoucherNumber} />
                          <div className="text-[10px] text-[var(--fiori-text-secondary)] mt-0.5">
                            فاکتور فروشنده: {r.invoiceNumber}
                          </div>
                        </div>
                      ),
                    },
                    { key: 'po', header: 'مرجع PO', render: r => <Code value={r.poNumber || '—'} /> },
                    { key: 'sup', header: 'تامین‌کننده', render: r => <span className="font-semibold text-xs">{r.supplierName}</span> },
                    {
                      key: 'dates',
                      header: 'تاریخ / سررسید',
                      align: 'center',
                      render: r => (
                        <div className="text-[11px] tabular-nums">
                          <div>{toPersianDigits(r.invoiceDateJalali)}</div>
                          <div className="text-[var(--fiori-text-secondary)]">سررسید: {toPersianDigits(r.dueDateJalali)}</div>
                        </div>
                      ),
                    },
                    {
                      key: 'total',
                      header: 'مبلغ فاکتور (تومان)',
                      align: 'left',
                      render: r => <span className="font-semibold tabular-nums text-xs">{formatNumber(r.grandTotalToman)}</span>,
                    },
                    {
                      key: 'status',
                      header: 'وضعیت تطبیق و پرداخت',
                      align: 'center',
                      render: r => (
                        <FioriObjectStatus
                          tone={INVOICE_STATUS_META[r.status]?.tone || 'neutral'}
                          label={INVOICE_STATUS_META[r.status]?.label || r.status}
                        />
                      ),
                    },
                    {
                      key: 'actions',
                      header: 'عملیات مالی',
                      render: r => (
                        <div className="flex items-center gap-1.5">
                          {r.status !== 'PAID' && r.status !== 'CANCELLED' && (
                            <>
                              {r.status !== 'APPROVED_FOR_PAYMENT' && (
                                <button
                                  type="button"
                                  onClick={() => handleUpdateInvoicePayment(r, 'APPROVED_FOR_PAYMENT')}
                                  className="sap-btn-default px-2 py-1 text-[11px] cursor-pointer whitespace-nowrap"
                                >
                                  تایید پرداخت
                                </button>
                              )}
                              <button
                                type="button"
                                onClick={() => handleUpdateInvoicePayment(r, 'PAID')}
                                className="sap-btn-emphasized px-2.5 py-1 text-[11px] cursor-pointer whitespace-nowrap"
                              >
                                ثبت تسویه (PAID)
                              </button>
                            </>
                          )}
                          {r.status === 'PAID' && (
                            <span className="text-[11px] text-[var(--fiori-positive)] font-semibold">
                              تسویه در {toPersianDigits(r.paidAtJalali || '')}
                            </span>
                          )}
                        </div>
                      ),
                    },
                  ]}
                />

                {/* Line-level 3-Way Match Audit Table */}
                {overview.vendorInvoices.some(i => i.matches.length > 0) && (
                  <div className="fiori-card p-4 space-y-2">
                    <h3 className="text-sm font-bold text-[var(--fiori-text-primary)]">
                      جزئیات ممیزی تطبیق سه‌طرفه (PO ↔ رسید قطعی انبار GRN ↔ فاکتور فروشنده)
                    </h3>
                    <FioriDataTable
                      viewId="mm-three-way-matches"
                      exportFileName="sap-mm-three-way-match-audit"
                      data={overview.vendorInvoices.flatMap(inv => inv.matches)}
                      rowKey={m => m.id}
                      columns={[
                        { key: 'po', header: 'PO / ردیف', render: m => <Code value={`${m.poNumber} #${m.poLineNumber}`} /> },
                        { key: 'part', header: 'کالا', render: m => <span className="text-xs font-medium">{m.partNumber} — {m.partName}</span> },
                        {
                          key: 'qtys',
                          header: 'سفارش / رسید واقعی / فاکتور',
                          align: 'center',
                          render: m => (
                            <span className="tabular-nums text-xs">
                              {formatNumber(m.poOrderedQty)} / <strong>{formatNumber(m.grnReceivedQty)}</strong> / {formatNumber(m.invoicedQty)}
                            </span>
                          ),
                        },
                        {
                          key: 'prices',
                          header: 'نرخ PO / نرخ فاکتور (تومان)',
                          align: 'center',
                          render: m => (
                            <span className="tabular-nums text-xs">
                              {formatNumber(m.poUnitPriceToman)} / <strong>{formatNumber(m.invoicedUnitPriceToman)}</strong>
                            </span>
                          ),
                        },
                        {
                          key: 'var',
                          header: 'انحراف تعدادی / قیمتی',
                          align: 'center',
                          render: m => (
                            <span className="tabular-nums text-xs">
                              تعداد: {formatNumber(m.qtyVariance)} | قیمت: {toPersianDigits(m.priceVariancePct)}٪
                            </span>
                          ),
                        },
                        {
                          key: 'st',
                          header: 'نتیجه تطبیق',
                          align: 'center',
                          render: m => (
                            <FioriObjectStatus
                              tone={THREE_WAY_META[m.status].tone}
                              label={THREE_WAY_META[m.status].label}
                            />
                          ),
                        },
                      ]}
                    />
                  </div>
                )}
              </div>
            )}

            {/* ================================================================= */}
            {/* TAB 5: REAL SUPPLIER OTIF SCORECARDS & MRP FEEDBACK               */}
            {/* ================================================================= */}
            {activeTab === 'scorecards' && (
              <div className="fiori-card p-4 space-y-3">
                <div>
                  <h3 className="text-sm font-bold text-[var(--fiori-text-primary)] flex items-center gap-1.5">
                    <Truck className="w-4 h-4 text-[var(--fiori-brand)]" />
                    کارت امتیاز عملکرد واقعی تامین‌کنندگان (OTIF) و بازخورد زمان تامین به MRP
                  </h3>
                  <p className="text-xs text-[var(--fiori-text-secondary)] mt-0.5">
                    محاسبه‌شده صرفاً از رسیدهای انبار قطعی‌شده (Movement 101)؛ تامین‌کنندگان بدون رسید واقعی بدون مقدار مصنوعی نمایش داده می‌شوند.
                  </p>
                </div>
                <FioriDataTable
                  viewId="mm-supplier-otif-scorecard"
                  exportFileName="sap-mm-supplier-otif"
                  enableViewControls
                  data={overview.scorecards}
                  rowKey={r => r.supplierId}
                  emptyState={
                    <div className="py-6 text-center text-xs text-[var(--fiori-text-secondary)]">
                      تامین‌کننده‌ای برای ارزیابی وجود ندارد.
                    </div>
                  }
                  columns={[
                    { key: 'code', header: 'کد', render: r => <Code value={r.supplierCode} /> },
                    { key: 'name', header: 'تامین‌کننده', render: r => <span className="font-semibold text-xs">{r.supplierName}</span> },
                    { key: 'pos', header: 'PO / ردیف تحویلی', align: 'center', render: r => <span className="tabular-nums text-xs">{toPersianDigits(r.totalPos)} / {toPersianDigits(r.deliveredPoLines)}</span> },
                    {
                      key: 'ot',
                      header: 'به‌موقع (On-Time)',
                      align: 'center',
                      render: r => <span className="tabular-nums text-xs">{r.onTimePct === null ? '—' : `${toPersianDigits(r.onTimePct)}٪`}</span>,
                    },
                    {
                      key: 'if',
                      header: 'کامل (In-Full)',
                      align: 'center',
                      render: r => <span className="tabular-nums text-xs">{r.inFullPct === null ? '—' : `${toPersianDigits(r.inFullPct)}٪`}</span>,
                    },
                    {
                      key: 'otif',
                      header: 'شاخص OTIF',
                      align: 'center',
                      render: r =>
                        r.otifPct === null ? (
                          <span className="text-xs text-[var(--fiori-text-muted)]">بدون رسید</span>
                        ) : (
                          <FioriObjectStatus
                            tone={r.otifPct >= 90 ? 'positive' : r.otifPct >= 70 ? 'critical' : 'negative'}
                            label={`${toPersianDigits(r.otifPct)}٪`}
                          />
                        ),
                    },
                    {
                      key: 'lt',
                      header: 'Lead Time تعهدی / واقعی',
                      align: 'center',
                      render: r => (
                        <span className="tabular-nums text-xs">
                          {toPersianDigits(r.promisedLeadTimeDays)} روز /{' '}
                          <strong>{r.actualLeadTimeDays !== null ? `${toPersianDigits(r.actualLeadTimeDays)} روز` : '—'}</strong>
                        </span>
                      ),
                    },
                    {
                      key: 'act',
                      header: 'بازخورد به MRP',
                      render: r => (
                        <button
                          type="button"
                          disabled={r.actualLeadTimeDays === null}
                          onClick={() => handleApplyLeadTimeToMrp(r)}
                          className="sap-btn-emphasized px-2.5 py-1 text-[11px] whitespace-nowrap cursor-pointer disabled:opacity-40"
                        >
                          اعمال زمان واقعی به MRP
                        </button>
                      ),
                    },
                  ]}
                />
              </div>
            )}
          </div>
        )}
      </DataStateView>

      {/* =================================================================== */}
      {/* MODAL 1: CREATE / EDIT SUPPLIER                                     */}
      {/* =================================================================== */}
      <FioriDialog
        isOpen={supplierDialogOpen}
        onClose={() => setSupplierDialogOpen(false)}
        title={editingSupplier ? `ویرایش تامین‌کننده — ${editingSupplier.code}` : 'ثبت تامین‌کننده جدید (Vendor Master)'}
        size="lg"
      >
        <form onSubmit={handleSaveSupplier} className="space-y-3 text-xs">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-[11px] font-semibold mb-1">نام تامین‌کننده *</label>
              <input value={supName} onChange={e => setSupName(e.target.value)} required className="fiori-input w-full h-9 text-xs" />
            </div>
            <div>
              <label className="block text-[11px] font-semibold mb-1">کد تامین‌کننده (اختیاری — تولید خودکار)</label>
              <input value={supCode} onChange={e => setSupCode(e.target.value)} disabled={Boolean(editingSupplier)} className="fiori-input w-full h-9 text-xs" dir="ltr" placeholder="SUP-0001" />
            </div>
            <div>
              <label className="block text-[11px] font-semibold mb-1">نوع تامین *</label>
              <select value={supCategory} onChange={e => setSupCategory(e.target.value as SupplierCategory)} className="fiori-input w-full h-9 text-xs">
                {Object.entries(SUPPLIER_CATEGORY_LABELS).map(([k, lbl]) => (
                  <option key={k} value={k}>{lbl}</option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-[11px] font-semibold mb-1">شناسه ملی / کد اقتصادی</label>
              <input value={supNationalId} onChange={e => setSupNationalId(e.target.value)} className="fiori-input w-full h-9 text-xs tabular-nums" dir="ltr" />
            </div>
            <div>
              <label className="block text-[11px] font-semibold mb-1">گریدهای مجاز (با کاما جدا شود)</label>
              <input value={supAllowedGrades} onChange={e => setSupAllowedGrades(e.target.value)} className="fiori-input w-full h-9 text-xs" dir="ltr" placeholder="ST14, DC01A, ST37" />
            </div>
            <div className="grid grid-cols-3 gap-2">
              <div>
                <label className="block text-[11px] font-semibold mb-1">مهلت پرداخت (روز)</label>
                <input type="number" min={0} value={supPaymentTerms} onChange={e => setSupPaymentTerms(e.target.value)} className="fiori-input w-full h-9 text-xs tabular-nums" />
              </div>
              <div>
                <label className="block text-[11px] font-semibold mb-1">امتیاز کیفی</label>
                <input type="number" min={0} max={100} value={supQualityScore} onChange={e => setSupQualityScore(e.target.value)} className="fiori-input w-full h-9 text-xs tabular-nums" />
              </div>
              <div>
                <label className="block text-[11px] font-semibold mb-1">وضعیت</label>
                <select value={supStatus} onChange={e => setSupStatus(e.target.value as SupplierStatus)} className="fiori-input w-full h-9 text-xs">
                  <option value="ACTIVE">فعال</option>
                  <option value="SUSPENDED">تعلیق</option>
                  <option value="BLACKLISTED">مسدود</option>
                </select>
              </div>
            </div>
            <div>
              <label className="block text-[11px] font-semibold mb-1">نام رابط فروش</label>
              <input value={supContact} onChange={e => setSupContact(e.target.value)} className="fiori-input w-full h-9 text-xs" />
            </div>
            <div>
              <label className="block text-[11px] font-semibold mb-1">تلفن تماس</label>
              <input value={supPhone} onChange={e => setSupPhone(e.target.value)} className="fiori-input w-full h-9 text-xs tabular-nums" dir="ltr" />
            </div>
          </div>
          <div>
            <label className="block text-[11px] font-semibold mb-1">نشانی</label>
            <input value={supAddress} onChange={e => setSupAddress(e.target.value)} className="fiori-input w-full h-9 text-xs" />
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <button type="button" onClick={() => setSupplierDialogOpen(false)} className="sap-btn-default px-3 py-1.5 text-xs cursor-pointer">انصراف</button>
            <button type="submit" disabled={savingSupplier} className="sap-btn-emphasized px-4 py-1.5 text-xs cursor-pointer disabled:opacity-50">
              {savingSupplier ? 'در حال ذخیره...' : 'ذخیره تامین‌کننده'}
            </button>
          </div>
        </form>
      </FioriDialog>

      {/* =================================================================== */}
      {/* MODAL 2: CREATE PURCHASE ORDER (DIRECT OR FROM APPROVED PR)         */}
      {/* =================================================================== */}
      <FioriDialog
        isOpen={poDialogOpen}
        onClose={() => setPoDialogOpen(false)}
        title={poRequisitionId ? 'صدور سفارش خرید رسمی (PO) از درخواست خرید (PR)' : 'صدور سفارش خرید رسمی جدید (PO)'}
        size="xl"
      >
        <form onSubmit={handleSubmitPo} className="space-y-3 text-xs">
          <div className="grid grid-cols-1 sm:grid-cols-4 gap-3">
            <div className="sm:col-span-2">
              <label className="block text-[11px] font-semibold mb-1">تامین‌کننده مجاز *</label>
              <select
                value={poSupplierId}
                onChange={e => {
                  const sid = e.target.value;
                  setPoSupplierId(sid);
                  const sup = activeSuppliers.find(s => s.id === sid);
                  if (sup) setPoPaymentDays(String(sup.paymentTermsDays));
                  setPoLines(prev =>
                    prev.map(line => {
                      const avl = findAvlEntry(sid, line.partId);
                      return avl ? { ...line, unitPriceToman: String(avl.baseUnitPriceToman) } : line;
                    }),
                  );
                }}
                required
                className="fiori-input w-full h-9 text-xs"
              >
                <option value="">انتخاب تامین‌کننده فعال...</option>
                {activeSuppliers.map(s => (
                  <option key={s.id} value={s.id}>{s.code} — {s.name}</option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-[11px] font-semibold mb-1">موعد تحویل پیش‌فرض</label>
              <input type="date" value={poExpectedDate} onChange={e => setPoExpectedDate(e.target.value)} required className="fiori-input w-full h-9 text-xs" />
            </div>
            <div>
              <label className="block text-[11px] font-semibold mb-1">مهلت پرداخت (روز)</label>
              <input type="number" min={0} value={poPaymentDays} onChange={e => setPoPaymentDays(e.target.value)} className="fiori-input w-full h-9 text-xs tabular-nums" />
            </div>
            <div className="sm:col-span-2">
              <label className="block text-[11px] font-semibold mb-1">قرارداد ساپکو / تامین (اختیاری)</label>
              <select value={poContractId} onChange={e => setPoContractId(e.target.value)} className="fiori-input w-full h-9 text-xs">
                <option value="">بدون قرارداد مرجع</option>
                {refData.contracts.map(c => (
                  <option key={c.id} value={c.id}>{c.contractNumber}{c.title ? ` — ${c.title}` : ''}</option>
                ))}
              </select>
            </div>
            <div className="sm:col-span-2">
              <label className="block text-[11px] font-semibold mb-1">محل تحویل</label>
              <input value={poDeliveryAddress} onChange={e => setPoDeliveryAddress(e.target.value)} className="fiori-input w-full h-9 text-xs" />
            </div>
          </div>

          <div className="space-y-2 border-t border-[var(--fiori-border-subtle)] pt-3">
            <div className="flex items-center justify-between">
              <span className="font-bold">اقلام سفارش خرید</span>
              {!poRequisitionId && (
                <button
                  type="button"
                  onClick={() =>
                    setPoLines(prev => [
                      ...prev,
                      {
                        partId: refData.parts[0]?.id || '',
                        orderedQty: '100',
                        unitPriceToman: '50000',
                        discountPercent: '0',
                        taxPercent: '10',
                        expectedDeliveryDate: poExpectedDate,
                      },
                    ])
                  }
                  className="sap-btn-default px-2.5 py-1 text-[11px] cursor-pointer"
                >
                  + افزودن ردیف
                </button>
              )}
            </div>

            {poLines.map((line, idx) => (
              <div key={idx} className="grid grid-cols-12 gap-2 items-end bg-[var(--fiori-bg-subtle)] p-2 rounded">
                <div className="col-span-4">
                  <label className="block text-[10px] mb-0.5">کالا</label>
                  {line.requisitionLineId ? (
                    <div className="h-8 flex items-center text-[11px] font-semibold truncate">{line.partLabel}</div>
                  ) : (
                    <select
                      value={line.partId}
                      onChange={e => {
                        const pid = e.target.value;
                        const avl = poSupplierId ? findAvlEntry(poSupplierId, pid) : undefined;
                        setPoLines(prev =>
                          prev.map((row, i) =>
                            i === idx
                              ? { ...row, partId: pid, unitPriceToman: avl ? String(avl.baseUnitPriceToman) : row.unitPriceToman }
                              : row,
                          ),
                        );
                      }}
                      required
                      className="fiori-input w-full h-8 text-xs"
                    >
                      {refData.parts.map(p => (
                        <option key={p.id} value={p.id}>{p.partNumber} — {p.name}</option>
                      ))}
                    </select>
                  )}
                </div>
                <div className="col-span-2">
                  <label className="block text-[10px] mb-0.5">مقدار</label>
                  <input
                    type="number"
                    min={0.001}
                    step="any"
                    value={line.orderedQty}
                    onChange={e => setPoLines(prev => prev.map((r, i) => (i === idx ? { ...r, orderedQty: e.target.value } : r)))}
                    required
                    className="fiori-input w-full h-8 text-xs tabular-nums"
                  />
                </div>
                <div className="col-span-2">
                  <label className="block text-[10px] mb-0.5">نرخ واحد (تومان)</label>
                  <input
                    type="number"
                    min={0}
                    value={line.unitPriceToman}
                    onChange={e => setPoLines(prev => prev.map((r, i) => (i === idx ? { ...r, unitPriceToman: e.target.value } : r)))}
                    required
                    className="fiori-input w-full h-8 text-xs tabular-nums"
                  />
                </div>
                <div className="col-span-1">
                  <label className="block text-[10px] mb-0.5">تخفیف٪</label>
                  <input
                    type="number"
                    min={0}
                    max={100}
                    value={line.discountPercent}
                    onChange={e => setPoLines(prev => prev.map((r, i) => (i === idx ? { ...r, discountPercent: e.target.value } : r)))}
                    className="fiori-input w-full h-8 text-xs tabular-nums"
                  />
                </div>
                <div className="col-span-1">
                  <label className="block text-[10px] mb-0.5">مالیات٪</label>
                  <input
                    type="number"
                    min={0}
                    max={50}
                    value={line.taxPercent}
                    onChange={e => setPoLines(prev => prev.map((r, i) => (i === idx ? { ...r, taxPercent: e.target.value } : r)))}
                    className="fiori-input w-full h-8 text-xs tabular-nums"
                  />
                </div>
                <div className="col-span-2 flex items-center justify-between gap-1">
                  <span className="text-[11px] font-semibold tabular-nums">
                    {formatNumber(
                      Math.round(
                        Number(line.orderedQty || 0) *
                          Number(line.unitPriceToman || 0) *
                          (1 - Number(line.discountPercent || 0) / 100) *
                          (1 + Number(line.taxPercent || 0) / 100),
                      ),
                    )}
                  </span>
                  {poLines.length > 1 && (
                    <button
                      type="button"
                      onClick={() => setPoLines(prev => prev.filter((_, i) => i !== idx))}
                      className="text-[var(--fiori-negative)] p-1 cursor-pointer"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>
              </div>
            ))}
          </div>

          <div>
            <label className="block text-[11px] font-semibold mb-1">توضیحات سفارش</label>
            <input value={poNotes} onChange={e => setPoNotes(e.target.value)} className="fiori-input w-full h-9 text-xs" />
          </div>

          <div className="flex justify-end gap-2 pt-2">
            <button type="button" onClick={() => setPoDialogOpen(false)} className="sap-btn-default px-3 py-1.5 text-xs cursor-pointer">انصراف</button>
            <button type="submit" disabled={savingPo || !poSupplierId} className="sap-btn-emphasized px-4 py-1.5 text-xs cursor-pointer disabled:opacity-50">
              {savingPo ? 'در حال صدور...' : 'صدور رسمی سفارش خرید (PO)'}
            </button>
          </div>
        </form>
      </FioriDialog>

      {/* =================================================================== */}
      {/* MODAL 3: POST REAL WAREHOUSE GOODS RECEIPT (GRN 101) FOR PO         */}
      {/* =================================================================== */}
      <FioriDialog
        isOpen={Boolean(grnPo)}
        onClose={() => setGrnPo(null)}
        title={`ثبت رسید انبار واقعی (حرکت ۱۰۱) برای سفارش خرید — ${grnPo?.poNumber || ''}`}
        size="lg"
      >
        {grnPo && (
          <form onSubmit={handleSubmitGrn} className="space-y-3 text-xs">
            <div className="p-2.5 rounded bg-[var(--fiori-bg-subtle)] text-[11px] text-[var(--fiori-text-secondary)]">
              این عملیات یک سند قطعی رسید انبار (InventoryDocument) در تراکنش اتمیک ثبت کرده، موجودی انبار (StockBalance)، مانده PO، وضعیت درخواست خرید (PR) و شاخص واقعی OTIF تامین‌کننده را همزمان به‌روزرسانی می‌کند.
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-[11px] font-semibold mb-1">انبار مقصد *</label>
                <select value={grnWarehouseId} onChange={e => setGrnWarehouseId(e.target.value)} required className="fiori-input w-full h-9 text-xs">
                  {refData.warehouses.map(w => (
                    <option key={w.id} value={w.id}>{w.code} — {w.name}</option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-[11px] font-semibold mb-1">تاریخ رسید</label>
                <input type="date" value={grnDate} onChange={e => setGrnDate(e.target.value)} required className="fiori-input w-full h-9 text-xs" />
              </div>
            </div>

            <div className="space-y-2">
              {grnLineInputs.map((row, idx) => (
                <div key={row.purchaseOrderLineId} className="grid grid-cols-12 gap-2 items-end border border-[var(--fiori-border-default)] p-2.5 rounded">
                  <div className="col-span-5">
                    <div className="font-semibold">{row.partName}</div>
                    <div className="text-[10px] text-[var(--fiori-text-secondary)] tabular-nums">
                      {row.partNumber} • مانده قابل دریافت: {formatNumber(row.remainingQty)} {row.unitCode}
                    </div>
                  </div>
                  <div className="col-span-3">
                    <label className="block text-[10px] mb-0.5">مقدار تحویلی ({row.unitCode})</label>
                    <input
                      type="number"
                      min={0}
                      max={row.remainingQty}
                      step="any"
                      value={row.quantity}
                      onChange={e =>
                        setGrnLineInputs(prev => prev.map((r, i) => (i === idx ? { ...r, quantity: e.target.value } : r)))
                      }
                      className="fiori-input w-full h-8 text-xs tabular-nums"
                    />
                  </div>
                  <div className="col-span-4">
                    <label className="block text-[10px] mb-0.5">شماره بچ / محموله (اختیاری)</label>
                    <input
                      value={row.lotNumber}
                      onChange={e =>
                        setGrnLineInputs(prev => prev.map((r, i) => (i === idx ? { ...r, lotNumber: e.target.value } : r)))
                      }
                      className="fiori-input w-full h-8 text-xs"
                      dir="ltr"
                      placeholder="LOT-..."
                    />
                  </div>
                </div>
              ))}
            </div>

            <div>
              <label className="block text-[11px] font-semibold mb-1">شرح سند انبار</label>
              <input value={grnNotes} onChange={e => setGrnNotes(e.target.value)} className="fiori-input w-full h-9 text-xs" />
            </div>

            <div className="flex justify-end gap-2 pt-2">
              <button type="button" onClick={() => setGrnPo(null)} className="sap-btn-default px-3 py-1.5 text-xs cursor-pointer">انصراف</button>
              <button type="submit" disabled={postingGrn} className="sap-btn-emphasized px-4 py-1.5 text-xs cursor-pointer disabled:opacity-50">
                {postingGrn ? 'در حال ثبت قطعی در انبار...' : 'ثبت قطعی رسید انبار ۱۰۱'}
              </button>
            </div>
          </form>
        )}
      </FioriDialog>

      {/* =================================================================== */}
      {/* MODAL 4: CREATE RFQ / SUBMIT VENDOR QUOTE / AWARD RFQ               */}
      {/* =================================================================== */}
      <FioriDialog isOpen={rfqDialogOpen} onClose={() => setRfqDialogOpen(false)} title="ایجاد استعلام قیمت (RFQ)" size="md">
        <form onSubmit={handleSubmitRfq} className="space-y-3 text-xs">
          <div>
            <label className="block text-[11px] font-semibold mb-1">عنوان استعلام *</label>
            <input value={rfqTitle} onChange={e => setRfqTitle(e.target.value)} required className="fiori-input w-full h-9 text-xs" />
          </div>
          <div>
            <label className="block text-[11px] font-semibold mb-1">مهلت دریافت پیشنهادها *</label>
            <input type="date" value={rfqClosingDate} onChange={e => setRfqClosingDate(e.target.value)} required className="fiori-input w-full h-9 text-xs" />
          </div>
          {!rfqRequisitionId && (
            <div className="grid grid-cols-3 gap-2">
              <div className="col-span-2">
                <label className="block text-[11px] font-semibold mb-1">کالا</label>
                <select value={rfqDirectPartId} onChange={e => setRfqDirectPartId(e.target.value)} required className="fiori-input w-full h-9 text-xs">
                  {refData.parts.map(p => (
                    <option key={p.id} value={p.id}>{p.partNumber} — {p.name}</option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-[11px] font-semibold mb-1">مقدار</label>
                <input type="number" min={1} value={rfqDirectQty} onChange={e => setRfqDirectQty(e.target.value)} required className="fiori-input w-full h-9 text-xs tabular-nums" />
              </div>
            </div>
          )}
          <div className="flex justify-end gap-2 pt-2">
            <button type="button" onClick={() => setRfqDialogOpen(false)} className="sap-btn-default px-3 py-1.5 text-xs cursor-pointer">انصراف</button>
            <button type="submit" disabled={savingRfq} className="sap-btn-emphasized px-4 py-1.5 text-xs cursor-pointer disabled:opacity-50">
              {savingRfq ? 'در حال ثبت...' : 'ایجاد استعلام RFQ'}
            </button>
          </div>
        </form>
      </FioriDialog>

      <FioriDialog
        isOpen={Boolean(quoteTarget)}
        onClose={() => setQuoteTarget(null)}
        title={`ثبت پیشنهاد قیمت تامین‌کننده — ${quoteTarget?.rfq.rfqNumber || ''}`}
        size="md"
      >
        {quoteTarget && (
          <form onSubmit={handleSubmitQuote} className="space-y-3 text-xs">
            <div className="p-2 rounded bg-[var(--fiori-bg-subtle)] font-semibold">{quoteTarget.partLabel}</div>
            <div>
              <label className="block text-[11px] font-semibold mb-1">تامین‌کننده فعال *</label>
              <select value={quoteSupplierId} onChange={e => setQuoteSupplierId(e.target.value)} required className="fiori-input w-full h-9 text-xs">
                <option value="">انتخاب تامین‌کننده...</option>
                {activeSuppliers.map(s => (
                  <option key={s.id} value={s.id}>{s.code} — {s.name}</option>
                ))}
              </select>
            </div>
            <div className="grid grid-cols-3 gap-2">
              <div>
                <label className="block text-[11px] font-semibold mb-1">قیمت واحد (تومان) *</label>
                <input type="number" min={1} value={quotePrice} onChange={e => setQuotePrice(e.target.value)} required className="fiori-input w-full h-9 text-xs tabular-nums" />
              </div>
              <div>
                <label className="block text-[11px] font-semibold mb-1">زمان تحویل (روز)</label>
                <input type="number" min={1} value={quoteLeadTime} onChange={e => setQuoteLeadTime(e.target.value)} required className="fiori-input w-full h-9 text-xs tabular-nums" />
              </div>
              <div>
                <label className="block text-[11px] font-semibold mb-1">تسویه (روز)</label>
                <input type="number" min={0} value={quotePaymentTerms} onChange={e => setQuotePaymentTerms(e.target.value)} className="fiori-input w-full h-9 text-xs tabular-nums" />
              </div>
            </div>
            <div>
              <label className="block text-[11px] font-semibold mb-1">توضیحات پیشنهاد</label>
              <input value={quoteNotes} onChange={e => setQuoteNotes(e.target.value)} className="fiori-input w-full h-9 text-xs" />
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button type="button" onClick={() => setQuoteTarget(null)} className="sap-btn-default px-3 py-1.5 text-xs cursor-pointer">انصراف</button>
              <button type="submit" disabled={savingQuote} className="sap-btn-emphasized px-4 py-1.5 text-xs cursor-pointer">
                {savingQuote ? 'در حال ثبت...' : 'ثبت پیشنهاد قیمت'}
              </button>
            </div>
          </form>
        )}
      </FioriDialog>

      <FioriDialog
        isOpen={Boolean(awardRfq)}
        onClose={() => setAwardRfq(null)}
        title={`انتخاب برنده استعلام و صدور خودکار PO — ${awardRfq?.rfqNumber || ''}`}
        size="md"
      >
        {awardRfq && (
          <form onSubmit={handleAwardRfq} className="space-y-3 text-xs">
            <div>
              <label className="block text-[11px] font-semibold mb-1">تامین‌کننده برنده *</label>
              <select value={awardSupplierId} onChange={e => setAwardSupplierId(e.target.value)} required className="fiori-input w-full h-9 text-xs">
                {Array.from(
                  new Map(
                    awardRfq.lines
                      .flatMap(l => l.quotes)
                      .map(q => [q.supplierId, `${q.supplierCode} — ${q.supplierName}`]),
                  ).entries(),
                ).map(([id, label]) => (
                  <option key={id} value={id}>{label}</option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-[11px] font-semibold mb-1">دلیل انتخاب برنده (ممیزی کمیته خرید)</label>
              <input value={awardNotes} onChange={e => setAwardNotes(e.target.value)} className="fiori-input w-full h-9 text-xs" placeholder="کمترین قیمت و زمان تحویل مطابق برنامه MRP" />
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button type="button" onClick={() => setAwardRfq(null)} className="sap-btn-default px-3 py-1.5 text-xs cursor-pointer">انصراف</button>
              <button type="submit" disabled={awarding} className="sap-btn-emphasized px-4 py-1.5 text-xs cursor-pointer">
                {awarding ? 'در حال صدور PO...' : 'تایید برنده و صدور خودکار PO'}
              </button>
            </div>
          </form>
        )}
      </FioriDialog>

      {/* =================================================================== */}
      {/* MODAL 5: REGISTER VENDOR INVOICE & AUTO 3-WAY MATCH                 */}
      {/* =================================================================== */}
      <FioriDialog
        isOpen={Boolean(invoicePo)}
        onClose={() => setInvoicePo(null)}
        title={`ثبت صورتحساب فروشنده و تطبیق سه‌طرفه (MIRO) — ${invoicePo?.poNumber || ''}`}
        size="xl"
      >
        {invoicePo && (
          <form onSubmit={handleSubmitInvoice} className="space-y-3 text-xs">
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div>
                <label className="block text-[11px] font-semibold mb-1">شماره فاکتور رسمی فروشنده *</label>
                <input value={invNumber} onChange={e => setInvNumber(e.target.value)} required className="fiori-input w-full h-9 text-xs" dir="ltr" />
              </div>
              <div>
                <label className="block text-[11px] font-semibold mb-1">تاریخ فاکتور</label>
                <input type="date" value={invDate} onChange={e => setInvDate(e.target.value)} required className="fiori-input w-full h-9 text-xs" />
              </div>
              <div>
                <label className="block text-[11px] font-semibold mb-1">تاریخ سررسید پرداخت</label>
                <input type="date" value={invDueDate} onChange={e => setInvDueDate(e.target.value)} required className="fiori-input w-full h-9 text-xs" />
              </div>
            </div>

            <div className="space-y-2">
              {invLines.map((line, idx) => (
                <div key={line.purchaseOrderLineId} className="grid grid-cols-12 gap-2 items-end bg-[var(--fiori-bg-subtle)] p-2.5 rounded">
                  <div className="col-span-5">
                    <div className="font-semibold">{line.partName}</div>
                    <div className="text-[10px] text-[var(--fiori-text-secondary)] tabular-nums">
                      PO: {formatNumber(line.poOrderedQty)} • رسید قطعی GRN: <strong>{formatNumber(line.grnReceivedQty)}</strong> • نرخ PO: {formatNumber(line.poUnitPriceToman)} ت
                    </div>
                  </div>
                  <div className="col-span-3">
                    <label className="block text-[10px] mb-0.5">مقدار درج‌شده در فاکتور</label>
                    <input
                      type="number"
                      min={0.001}
                      step="any"
                      value={line.invoicedQty}
                      onChange={e => setInvLines(prev => prev.map((r, i) => (i === idx ? { ...r, invoicedQty: e.target.value } : r)))}
                      required
                      className="fiori-input w-full h-8 text-xs tabular-nums"
                    />
                  </div>
                  <div className="col-span-4">
                    <label className="block text-[10px] mb-0.5">نرخ واحد فاکتور (تومان)</label>
                    <input
                      type="number"
                      min={0}
                      value={line.invoicedUnitPriceToman}
                      onChange={e => setInvLines(prev => prev.map((r, i) => (i === idx ? { ...r, invoicedUnitPriceToman: e.target.value } : r)))}
                      required
                      className="fiori-input w-full h-8 text-xs tabular-nums"
                    />
                  </div>
                </div>
              ))}
            </div>

            <div>
              <label className="block text-[11px] font-semibold mb-1">توضیحات مالی</label>
              <input value={invNotes} onChange={e => setInvNotes(e.target.value)} className="fiori-input w-full h-9 text-xs" />
            </div>

            <div className="flex justify-end gap-2 pt-2">
              <button type="button" onClick={() => setInvoicePo(null)} className="sap-btn-default px-3 py-1.5 text-xs cursor-pointer">انصراف</button>
              <button type="submit" disabled={savingInvoice} className="sap-btn-emphasized px-4 py-1.5 text-xs cursor-pointer">
                {savingInvoice ? 'در حال تطبیق سه‌طرفه...' : 'ثبت فاکتور و اجرای تطبیق سه‌طرفه'}
              </button>
            </div>
          </form>
        )}
      </FioriDialog>

      {/* =================================================================== */}
      {/* MODAL 6: DISCREPANCY OVERRIDE REASON / CANCEL PO CONFIRM            */}
      {/* =================================================================== */}
      <FioriDialog
        isOpen={Boolean(overrideInvoice)}
        onClose={() => setOverrideInvoice(null)}
        title="مجوز استثنای مالی برای صورتحساب دارای مغایرت سه‌طرفه"
        size="sm"
      >
        {overrideInvoice && (
          <div className="space-y-3 text-xs">
            <div className="p-2.5 rounded bg-[var(--fiori-negative-bg)] text-[var(--fiori-negative)] flex items-start gap-2">
              <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>
                صورتحساب <strong>{overrideInvoice.invoice.invoiceNumber}</strong> دارای مغایرت تعدادی یا قیمتی است. برای تایید پرداخت، ثبت علت و شماره مجوز مدیریت الزامی است.
              </span>
            </div>
            <div>
              <label className="block text-[11px] font-semibold mb-1">دلیل مجوز استثنا (Override Reason) *</label>
              <input
                value={overrideReason}
                onChange={e => setOverrideReason(e.target.value)}
                required
                className="fiori-input w-full h-9 text-xs"
                placeholder="مثال: تایید افزایش نرخ ۲.۵٪ طی نامه مدیریت بازرگانی"
              />
            </div>
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setOverrideInvoice(null)} className="sap-btn-default px-3 py-1.5 text-xs cursor-pointer">انصراف</button>
              <button
                type="button"
                disabled={overrideReason.trim().length < 5}
                onClick={() =>
                  handleUpdateInvoicePayment(
                    overrideInvoice.invoice,
                    overrideInvoice.targetStatus,
                    overrideReason.trim(),
                  )
                }
                className="sap-btn-emphasized px-4 py-1.5 text-xs cursor-pointer disabled:opacity-40"
              >
                ثبت مجوز و تایید پرداخت
              </button>
            </div>
          </div>
        )}
      </FioriDialog>

      <FioriDialog
        isOpen={Boolean(cancellingPo)}
        onClose={() => setCancellingPo(null)}
        title={`ابطال سفارش خرید — ${cancellingPo?.poNumber || ''}`}
        size="sm"
      >
        <div className="space-y-3 text-xs">
          <p>آیا از ابطال سفارش خرید <strong>{cancellingPo?.poNumber}</strong> اطمینان دارید؟</p>
          <input
            value={cancelReason}
            onChange={e => setCancelReason(e.target.value)}
            placeholder="علت ابطال..."
            className="fiori-input w-full h-9 text-xs"
          />
          <div className="flex justify-end gap-2">
            <button type="button" onClick={() => setCancellingPo(null)} className="sap-btn-default px-3 py-1.5 text-xs cursor-pointer">انصراف</button>
            <button type="button" onClick={handleConfirmCancelPo} className="sap-btn-emphasized px-3.5 py-1.5 text-xs cursor-pointer">
              تایید ابطال PO
            </button>
          </div>
        </div>
      </FioriDialog>

      {/* Official A4 Purchase Order Print Modal */}
      <PurchaseOrderPrintModal po={printingPo} onClose={() => setPrintingPo(null)} />
    </div>
  );
};
