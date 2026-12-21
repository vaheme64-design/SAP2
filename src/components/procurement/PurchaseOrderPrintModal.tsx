import React from 'react';
import { FioriDialog, Code } from '../fiori/ui';
import { A4PrintDocumentLayout } from '../common/A4PrintDocumentLayout';
import type { PurchaseOrderDto } from '../../types/procurement';
import { formatNumber, toPersianDigits } from '../../utils/formatters';

interface PurchaseOrderPrintModalProps {
  po: PurchaseOrderDto | null;
  onClose: () => void;
}

const PO_STATUS_LABELS: Record<string, string> = {
  DRAFT: 'پیش‌نویس',
  ISSUED: 'صادرشده (رسمی)',
  PARTIALLY_RECEIVED: 'دریافت جزئی',
  RECEIVED: 'تکمیل رسید انبار',
  CLOSED: 'بسته‌شده و تسویه',
  CANCELLED: 'ابطال‌شده',
};

export const PurchaseOrderPrintModal: React.FC<PurchaseOrderPrintModalProps> = ({ po, onClose }) => {
  if (!po) return null;

  return (
    <FioriDialog
      isOpen={Boolean(po)}
      onClose={onClose}
      title={`پیش‌نمایش و چاپ رسمی A4 سفارش خرید — ${po.poNumber}`}
      size="xl"
      footer={
        <div className="flex items-center justify-end gap-2 no-print">
          <button
            type="button"
            onClick={onClose}
            className="sap-btn-default px-3.5 py-1.5 text-xs cursor-pointer"
          >
            بستن
          </button>
        </div>
      }
    >
      <A4PrintDocumentLayout
        companyName="صنایع قطعه‌سازی کوثر پارس — واحد بازرگانی و تدارکات (SAP MM)"
        documentTitle="فرم رسمی سفارش خرید کالا / خدمات (Purchase Order)"
        documentNumber={po.poNumber}
        dateIso={po.orderDate}
        printButtonLabel="چاپ رسمی A4 سفارش خرید"
        metaFields={[
          { label: 'شماره سفارش خرید (PO)', value: po.poNumber, isCode: true },
          { label: 'تاریخ صدور (جلالی)', value: toPersianDigits(po.orderDateJalali) },
          { label: 'موعد تحویل قراردادی', value: toPersianDigits(po.expectedDeliveryDateJalali) },
          { label: 'وضعیت سفارش', value: PO_STATUS_LABELS[po.status] || po.status },
          { label: 'مرجع درخواست خرید (PR)', value: po.prNumber || 'مستقیم', isCode: Boolean(po.prNumber) },
          { label: 'مرجع استعلام قیمت (RFQ)', value: po.rfqNumber || '—', isCode: Boolean(po.rfqNumber) },
          { label: 'قرارداد مرجع (ساپکو/تامین)', value: po.contractNumber || '—', isCode: Boolean(po.contractNumber) },
          { label: 'شرایط تسویه و پرداخت', value: `${toPersianDigits(po.paymentTermsDays)} روز پس از رسید و تطبیق سه‌طرفه` },
        ]}
        signatures={[
          { role: 'تنظیم‌کننده (کارشناس خرید)', name: po.createdByName || 'نام، امضا و تاریخ' },
          { role: 'تایید مدیر تدارکات و بازرگانی' },
          { role: 'تایید مدیریت مالی و کنترل بودجه' },
          { role: 'مهر و امضای فروشنده / تامین‌کننده', name: po.supplierName },
        ]}
        footerNote="توجه: تحویل کالا در انبار مرکزی کوثر پارس منوط به ارائه اصل بارنامه، گواهی کیفیت/آنالیز شیمیایی (برای ورق و مواد اولیه) و درج شماره سفارش خرید (PO) بر روی فاکتور رسمی است. تسویه حساب تنها پس از تایید تطبیق سه‌طرفه (PO / رسید انبار / فاکتور) انجام می‌پذیرد."
      >
        <div className="space-y-4">
          {/* Buyer & Seller Identification Grid */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-[11px]">
            <div className="border border-[#c2ccd6] rounded-[var(--fiori-radius-sm)] p-3 space-y-1.5">
              <div className="font-bold text-[#1d2d3e] border-b border-[#e2e7ec] pb-1">
                مشخصات خریدار و محل تحویل
              </div>
              <div className="flex justify-between gap-2">
                <span className="text-[#576b7f]">خریدار:</span>
                <span className="font-semibold">صنایع قطعه‌سازی کوثر پارس</span>
              </div>
              <div className="flex justify-between gap-2">
                <span className="text-[#576b7f]">محل تحویل کالا:</span>
                <span className="font-semibold text-left">
                  {po.deliveryAddress || 'کارخانه کوثر پارس — انبار مرکزی'}
                </span>
              </div>
              <div className="flex justify-between gap-2">
                <span className="text-[#576b7f]">واحد پول قرارداد:</span>
                <span className="font-semibold">{po.currency === 'TOMAN' ? 'تومان (IRR/10)' : po.currency}</span>
              </div>
            </div>

            <div className="border border-[#c2ccd6] rounded-[var(--fiori-radius-sm)] p-3 space-y-1.5">
              <div className="font-bold text-[#1d2d3e] border-b border-[#e2e7ec] pb-1">
                مشخصات فروشنده / تامین‌کننده
              </div>
              <div className="flex justify-between gap-2">
                <span className="text-[#576b7f]">نام فروشنده:</span>
                <span className="font-semibold">{po.supplierName}</span>
              </div>
              <div className="flex justify-between gap-2">
                <span className="text-[#576b7f]">کد تامین‌کننده / شناسه اقتصادی:</span>
                <span className="font-semibold tabular-nums">
                  <Code value={po.supplierCode} />
                  {po.supplierNationalId ? ` — ${toPersianDigits(po.supplierNationalId)}` : ''}
                </span>
              </div>
              <div className="flex justify-between gap-2">
                <span className="text-[#576b7f]">تلفن و نشانی:</span>
                <span className="text-left">
                  {[po.supplierPhone ? toPersianDigits(po.supplierPhone) : null, po.supplierAddress]
                    .filter(Boolean)
                    .join(' | ') || '—'}
                </span>
              </div>
            </div>
          </div>

          {/* Line Items Table */}
          <div className="overflow-x-auto border border-[#c2ccd6] rounded-[var(--fiori-radius-sm)]">
            <table className="w-full border-collapse text-[11px]">
              <thead>
                <tr className="bg-[#f5f6f7] border-b border-[#c2ccd6] text-[#1d2d3e]">
                  <th className="py-2 px-2 text-center border-l border-[#e2e7ec] w-10">ردیف</th>
                  <th className="py-2 px-2 text-right border-l border-[#e2e7ec]">کد کالا</th>
                  <th className="py-2 px-2 text-right border-l border-[#e2e7ec]">شرح کالا / قطعه</th>
                  <th className="py-2 px-2 text-center border-l border-[#e2e7ec]">واحد</th>
                  <th className="py-2 px-2 text-center border-l border-[#e2e7ec]">مقدار سفارش</th>
                  <th className="py-2 px-2 text-center border-l border-[#e2e7ec]">نرخ واحد (تومان)</th>
                  <th className="py-2 px-2 text-center border-l border-[#e2e7ec]">تخفیف٪</th>
                  <th className="py-2 px-2 text-center border-l border-[#e2e7ec]">مالیات٪</th>
                  <th className="py-2 px-2 text-left border-l border-[#e2e7ec]">جمع کل ردیف (تومان)</th>
                  <th className="py-2 px-2 text-center">موعد تحویل</th>
                </tr>
              </thead>
              <tbody>
                {po.lines.map(line => (
                  <tr key={line.id} className="border-b border-[#e2e7ec] last:border-b-0">
                    <td className="py-2 px-2 text-center border-l border-[#e2e7ec] tabular-nums">
                      {toPersianDigits(line.lineNumber)}
                    </td>
                    <td className="py-2 px-2 text-right border-l border-[#e2e7ec]" dir="ltr">
                      <span className="font-mono text-[10px]">{line.partNumber}</span>
                    </td>
                    <td className="py-2 px-2 text-right border-l border-[#e2e7ec]">
                      <div className="font-semibold text-[#1d2d3e]">{line.partName}</div>
                      {line.notes && (
                        <div className="text-[10px] text-[#576b7f] mt-0.5">{line.notes}</div>
                      )}
                    </td>
                    <td className="py-2 px-2 text-center border-l border-[#e2e7ec]">{line.unitCode}</td>
                    <td className="py-2 px-2 text-center border-l border-[#e2e7ec] font-semibold tabular-nums">
                      {formatNumber(line.orderedQtyNumber)}
                    </td>
                    <td className="py-2 px-2 text-center border-l border-[#e2e7ec] tabular-nums">
                      {formatNumber(line.unitPriceToman)}
                    </td>
                    <td className="py-2 px-2 text-center border-l border-[#e2e7ec] tabular-nums">
                      {toPersianDigits(line.discountPercent)}٪
                    </td>
                    <td className="py-2 px-2 text-center border-l border-[#e2e7ec] tabular-nums">
                      {toPersianDigits(line.taxPercent)}٪
                    </td>
                    <td className="py-2 px-2 text-left border-l border-[#e2e7ec] font-semibold tabular-nums">
                      {formatNumber(line.lineTotalToman)}
                    </td>
                    <td className="py-2 px-2 text-center tabular-nums">
                      {toPersianDigits(line.expectedDeliveryDateJalali)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {/* Totals & Commercial Terms */}
          <div className="grid grid-cols-1 sm:grid-cols-12 gap-3 items-start">
            <div className="sm:col-span-7 border border-[#c2ccd6] rounded-[var(--fiori-radius-sm)] p-3 text-[11px] space-y-1.5">
              <div className="font-bold text-[#1d2d3e]">توضیحات و شروط اختصاصی سفارش</div>
              <p className="text-[#475b70] leading-relaxed whitespace-pre-wrap">
                {po.notes || 'مطابق استانداردهای فنی، ابعادی و کیفی مهندسی کوثر پارس و بسته‌بندی ایمن جهت حمل و نقل.'}
              </p>
            </div>
            <div className="sm:col-span-5 border border-[#c2ccd6] rounded-[var(--fiori-radius-sm)] p-3 text-[11px] space-y-1.5 tabular-nums">
              <div className="flex justify-between">
                <span className="text-[#576b7f]">جمع ناخالص اقلام:</span>
                <span>{formatNumber(po.subtotalToman)} تومان</span>
              </div>
              <div className="flex justify-between">
                <span className="text-[#576b7f]">جمع تخفیفات:</span>
                <span>{formatNumber(po.discountTotalToman)} تومان</span>
              </div>
              <div className="flex justify-between">
                <span className="text-[#576b7f]">مالیات بر ارزش افزوده:</span>
                <span>{formatNumber(po.taxTotalToman)} تومان</span>
              </div>
              <div className="flex justify-between pt-2 border-t border-[#c2ccd6] text-xs font-bold text-[#1d2d3e]">
                <span>مبلغ قابل پرداخت نهایی:</span>
                <span>{formatNumber(po.grandTotalToman)} تومان</span>
              </div>
            </div>
          </div>
        </div>
      </A4PrintDocumentLayout>
    </FioriDialog>
  );
};
