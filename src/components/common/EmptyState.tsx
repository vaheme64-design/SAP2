import React from 'react';
import {
  Inbox,
  Filter,
  Plus,
  RefreshCw,
  Search,
  PackageSearch,
  FileQuestion,
  CalendarX2,
  Wrench,
  Layers,
  ArrowLeft,
  LucideIcon,
} from 'lucide-react';
import { toPersianDigits } from '../../utils/formatters';

export type EmptyStateVariant =
  | 'NO_DATA'
  | 'FILTER_NO_MATCH'
  | 'SEARCH_NO_MATCH'
  | 'NO_SCHEDULE'
  | 'NO_DOWNTIME'
  | 'NO_WIP'
  | 'NO_CONTRACTS'
  | 'CUSTOM';

export type GuidedModuleKey =
  | 'MRP'
  | 'INVENTORY'
  | 'PRODUCTION'
  | 'QUALITY'
  | 'MACHINES'
  | 'CONTRACTS';

export interface GuidedEmptyAction {
  stepNumber: number;
  label: string;
  description?: string;
  hashTarget?: string;
  onClick?: () => void;
}

/**
 * UX-9: Default 3-step linked onboarding paths per ERP module.
 */
export const MODULE_GUIDED_EMPTY_ACTIONS: Record<GuidedModuleKey, GuidedEmptyAction[]> = {
  MRP: [
    { stepNumber: 1, label: 'تعریف قطعه و درخت محصول (BOM)', description: 'ثبت اقلام مواد اولیه و نیمه‌ساخته', hashTarget: '#/master_data?section=BOM' },
    { stepNumber: 2, label: 'ساخت مسیر تولید (Routing)', description: 'تعیین عملیات، ایستگاه و زمان سیکل', hashTarget: '#/master_data?section=ROUTINGS' },
    { stepNumber: 3, label: 'ورود تقاضای مشتری یا برنامه ساپکو', description: 'ثبت برنامه تولید و اجرای MRP', hashTarget: '#/planning/orders' },
  ],
  INVENTORY: [
    { stepNumber: 1, label: 'تعریف کالا و انبارها', description: 'تنظیم کد فنی و واحد اندازه‌گیری', hashTarget: '#/master_data?section=PARTS' },
    { stepNumber: 2, label: 'ثبت موجودی اول دوره یا رسید انبار', description: 'ورود کلاف یا قطعات به کاردکس رسمی', hashTarget: '#/inventory/movement' },
    { stepNumber: 3, label: 'تنظیم نقطه سفارش و سیاست (Q,R)', description: 'فعال‌سازی هشدار کسری و طبقه‌بندی ABC/XYZ', hashTarget: '#/inventory/control-suite' },
  ],
  PRODUCTION: [
    { stepNumber: 1, label: 'تکمیل مسیر ساخت و BOM قطعه', description: 'تعریف مراحل OP10 تا مونتاژ نهایی', hashTarget: '#/master_data?section=ROUTINGS' },
    { stepNumber: 2, label: 'صدور دستور ساخت (MO)', description: 'ایجاد دستور کار و رزرو ورق/مواد', hashTarget: '#/production/orders' },
    { stepNumber: 3, label: 'ابلاغ و شروع در کنسول کارگاه', description: 'ثبت تولید سالم، ضایعات و توقف', hashTarget: '#/production/shop_floor' },
  ],
  QUALITY: [
    { stepNumber: 1, label: 'ثبت رسید ورودی جهت بازرسی کیفی', description: 'ارسال محموله به وضعیت قرنطینه (QI)', hashTarget: '#/inventory/movement' },
    { stepNumber: 2, label: 'اجرای بازرسی و چک‌لیست QM', description: 'تایید یا رد کیفی و آزادسازی موجودی', hashTarget: '#/inventory/quality' },
    { stepNumber: 3, label: 'مدیریت عدم انطباق (NCR) و بازکاری', description: 'ثبت ریشه خطا و اصلاح فرآیند', hashTarget: '#/inventory/quality' },
  ],
  MACHINES: [
    { stepNumber: 1, label: 'تعریف سالن‌ها و ماشین‌آلات پرس/جوش', description: 'ثبت تناژ، شیفت کاری و ظرفیت اسمی', hashTarget: '#/machines?mchTab=machines' },
    { stepNumber: 2, label: 'ثبت قالب‌ها (Die/Mold) و عمر ضرب', description: 'پایش سلامت قالب و هشدار پیش‌تعمیر', hashTarget: '#/machines?mchTab=dies' },
    { stepNumber: 3, label: 'برنامه‌ریزی نت پیشگیرانه (PM)', description: 'ثبت دستور کار نت و کاهش توقفات', hashTarget: '#/machines?mchTab=maintenance' },
  ],
  CONTRACTS: [
    { stepNumber: 1, label: 'تعریف قرارداد یا سهمیه ساپکو', description: 'ثبت مالکیت امانی و سقف وزنی قرارداد', hashTarget: '#/contracts?contractsTab=CONTRACTS_QUOTAS' },
    { stepNumber: 2, label: 'ثبت سفارش مشتری و برنامه تحویل', description: 'اتصال تعهدات فروش به MPS و MRP', hashTarget: '#/contracts?contractsTab=CUSTOMER_ORDERS' },
    { stepNumber: 3, label: 'ورود کلاف ورق مرتبط با قرارداد', description: 'ردیابی موجودی و مصرف امانی', hashTarget: '#/inventory/coils' },
  ],
};

interface EmptyStateProps {
  variant?: EmptyStateVariant;
  icon?: LucideIcon;
  title?: string;
  description?: string;
  steps?: string[];
  /** UX-9: Optional module key to render 3 clickable onboarding actions automatically */
  moduleGuideKey?: GuidedModuleKey;
  guidedActions?: GuidedEmptyAction[];
  actionLabel?: string;
  onAction?: () => void;
  secondaryActionLabel?: string;
  onSecondaryAction?: () => void;
  className?: string;
  compact?: boolean;
}

const PRESET_CONFIGS: Record<
  EmptyStateVariant,
  {
    icon: LucideIcon;
    title: string;
    description: string;
    steps: string[];
    actionLabel?: string;
    secondaryActionLabel?: string;
    defaultModuleGuide?: GuidedModuleKey;
  }
> = {
  NO_DATA: {
    icon: Inbox,
    title: 'هنوز هیچ داده‌ای ثبت نشده است',
    description: 'برای آغاز کار با این بخش از سیستم، اولین رکورد را ثبت کنید یا از سه قدم پیشنهادی زیر شروع نمایید.',
    steps: [
      'گام ۱: از دکمه افزودن جدید در بالای جدول استفاده کنید.',
      'گام ۲: فیلدهای الزامی فرم را تکمیل کرده و ذخیره نمایید.',
    ],
    actionLabel: 'ثبت اولین رکورد',
  },
  FILTER_NO_MATCH: {
    icon: Filter,
    title: 'هیچ ردیفی با فیلترهای انتخابی یافت نشد',
    description: 'فیلترهای اعمال‌شده (مثل سالن، شیفت یا وضعیت) باعث محدود شدن نتایج جدول شده‌اند.',
    steps: [
      'فیلترهای بالای جدول را روی «همه» یا حالت عمومی‌تر تنظیم کنید.',
      'یا با زدن دکمه زیر، تمامی فیلترهای جستجو را ریست نمایید.',
    ],
    actionLabel: 'پاک‌کردن فیلترها',
  },
  SEARCH_NO_MATCH: {
    icon: Search,
    title: 'نتیجه‌ای برای جستجوی شما یافت نشد',
    description: 'کلمه کلیدی یا کد واردشده با هیچ‌یک از ردیف‌های فعال سیستم تطابق ندارد.',
    steps: [
      'املای کد فنی یا نام قطعه را بررسی کنید.',
      'از وارد کردن عبارات کوتاه‌تر یا بخشی از کد قطعه استفاده کنید.',
    ],
    actionLabel: 'پاک‌کردن متن جستجو',
  },
  NO_SCHEDULE: {
    icon: CalendarX2,
    title: 'هیچ برنامه تولیدی برای این روز یا شیفت تعریف نشده است',
    description: 'در تقویم تولید انتخابی، هنوز دستور کار فعالی زمان‌بندی نشده است.',
    steps: [
      'گام ۱: از تب «ماتریس برنامه‌ریزی» روز و شیفت مورد نظر را برای قطعات تایید کنید.',
      'گام ۲: یا از دکمه «انتقال مانده به شیفت بعد» جهت سرریز کار شیفت قبل استفاده نمایید.',
    ],
    actionLabel: 'تنظیم برنامه جدید در ماتریس',
    defaultModuleGuide: 'MRP',
  },
  NO_DOWNTIME: {
    icon: Wrench,
    title: 'هیچ توقف ثبت‌شده‌ای در این بازه وجود ندارد',
    description: 'خطوط تولید در بالاترین سطح آمادگی (Availability ۱۰۰٪) کار کرده‌اند و لاگ توقفی ثبت نشده است.',
    steps: [
      'در صورت وقوع خرابی یا تعویض قالب (SMED)، از دکمه زیر جهت ثبت توقف جدید استفاده نمایید.',
    ],
    actionLabel: 'ثبت لاگ توقف دستگاه',
    defaultModuleGuide: 'MACHINES',
  },
  NO_WIP: {
    icon: Layers,
    title: 'بافر بین‌ایستگاهی (WIP) خالی است',
    description: 'در حال حاضر هیچ قطعه نیمه‌ساخته‌ای بین مراحل این عملیات انباشته نشده است.',
    steps: [
      'گام ۱: مرحله ماقبل (OP قبلی) باید تولید سالم ثبت کند تا بافر ورودی تغذیه شود.',
      'گام ۲: مواد اولیه یا ورق رول پای دستگاه تخصیص داده شود.',
    ],
    actionLabel: 'مشاهده ماتریس تغذیه خط',
    defaultModuleGuide: 'PRODUCTION',
  },
  NO_CONTRACTS: {
    icon: PackageSearch,
    title: 'قرارداد یا سفارش بازی برای تحویل وجود ندارد',
    description: 'تمام قراردادهای ساپکو تحویل شده یا هنوز قراردادی در سیستم وارد نشده است.',
    steps: [
      'شماره سفارش یا متمم قرارداد تیراژ خودروساز را وارد نمایید.',
    ],
    actionLabel: 'ثبت قرارداد جدید با ساپکو',
    defaultModuleGuide: 'CONTRACTS',
  },
  CUSTOM: {
    icon: FileQuestion,
    title: 'اطلاعاتی یافت نشد',
    description: 'برای ادامه، ورودی‌های لازم را تکمیل کنید.',
    steps: [],
  },
};

export const EmptyState: React.FC<EmptyStateProps> = ({
  variant = 'NO_DATA',
  icon,
  title,
  description,
  steps,
  moduleGuideKey,
  guidedActions,
  actionLabel,
  onAction,
  secondaryActionLabel,
  onSecondaryAction,
  className = '',
  compact = false,
}) => {
  const config = PRESET_CONFIGS[variant] || PRESET_CONFIGS.NO_DATA;
  const FinalIcon = icon || config.icon;
  const finalTitle = title || config.title;
  const finalDescription = description || config.description;
  const finalSteps = steps || config.steps;
  const finalActionLabel = actionLabel || config.actionLabel;
  const finalSecondaryLabel = secondaryActionLabel || config.secondaryActionLabel;

  const resolvedGuideKey = moduleGuideKey || config.defaultModuleGuide;
  const resolvedGuidedActions =
    guidedActions || (resolvedGuideKey ? MODULE_GUIDED_EMPTY_ACTIONS[resolvedGuideKey] : undefined);

  const handleGuidedClick = (item: GuidedEmptyAction) => {
    if (item.onClick) {
      item.onClick();
      return;
    }
    if (item.hashTarget && typeof window !== 'undefined') {
      window.location.hash = item.hashTarget;
    }
  };

  if (compact) {
    return (
      <div
        className={`flex flex-col items-center justify-center p-5 text-center text-[var(--fiori-text-secondary)] rounded-[var(--fiori-radius-md)] border border-dashed border-[var(--fiori-border-strong)] bg-[var(--fiori-bg-subtle)] ${className}`}
      >
        <div className="w-9 h-9 rounded-[var(--fiori-radius-sm)] bg-[var(--fiori-brand-bg)] border border-[var(--fiori-brand-border)] flex items-center justify-center text-[var(--fiori-brand)] mb-2">
          <FinalIcon className="w-4 h-4 stroke-[1.6]" />
        </div>
        <h4 className="font-semibold text-xs text-[var(--fiori-text-primary)]">{finalTitle}</h4>
        <p className="text-[11px] text-[var(--fiori-text-secondary)] max-w-sm mt-1 leading-relaxed">
          {finalDescription}
        </p>
        {finalActionLabel && onAction && (
          <button
            type="button"
            onClick={onAction}
            className="sap-btn-emphasized mt-3 px-3 py-1.5 text-xs cursor-pointer"
          >
            {finalActionLabel}
          </button>
        )}
      </div>
    );
  }

  return (
    <div
      dir="rtl"
      className={`flex flex-col items-center justify-center p-6 md:p-8 text-center rounded-[var(--fiori-radius-md)] border border-dashed border-[var(--fiori-border-strong)] bg-[var(--fiori-bg-surface)] ${className}`}
    >
      <div className="w-12 h-12 rounded-[var(--fiori-radius-md)] bg-[var(--fiori-brand-bg)] border border-[var(--fiori-brand-border)] flex items-center justify-center text-[var(--fiori-brand)] mb-3">
        <FinalIcon className="w-6 h-6 stroke-[1.6]" />
      </div>

      <h3 className="font-semibold text-sm text-[var(--fiori-text-primary)] mb-1">{finalTitle}</h3>
      <p className="text-xs text-[var(--fiori-text-secondary)] max-w-md mx-auto leading-relaxed mb-4">
        {finalDescription}
      </p>

      {/* UX-9: Guided 3-step clickable onboarding cards */}
      {resolvedGuidedActions && resolvedGuidedActions.length > 0 ? (
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 max-w-2xl w-full mb-4 text-right">
          {resolvedGuidedActions.map(item => (
            <button
              key={item.stepNumber}
              type="button"
              onClick={() => handleGuidedClick(item)}
              className="group p-3 rounded-[var(--fiori-radius-sm)] border border-[var(--fiori-border-default)] bg-[var(--fiori-bg-subtle)] hover:border-[var(--fiori-brand)] hover:bg-[var(--fiori-brand-bg)]/35 transition text-right flex flex-col justify-between gap-1.5 cursor-pointer"
            >
              <div className="flex items-center justify-between gap-2">
                <span className="inline-flex items-center justify-center w-5 h-5 rounded-full bg-[var(--fiori-brand)] text-white text-[10px] font-bold">
                  {toPersianDigits(item.stepNumber)}
                </span>
                <ArrowLeft className="w-3.5 h-3.5 text-[var(--fiori-text-muted)] group-hover:text-[var(--fiori-brand)] transition" />
              </div>
              <div className="text-xs font-semibold text-[var(--fiori-text-primary)] leading-snug">
                {item.label}
              </div>
              {item.description && (
                <div className="text-[10px] text-[var(--fiori-text-secondary)] leading-relaxed">
                  {item.description}
                </div>
              )}
            </button>
          ))}
        </div>
      ) : (
        finalSteps &&
        finalSteps.length > 0 && (
          <div className="bg-[var(--fiori-bg-subtle)] border border-[var(--fiori-border-default)] rounded-[var(--fiori-radius-sm)] p-3 max-w-md w-full text-right text-xs mb-4">
            <div className="text-[11px] font-semibold text-[var(--fiori-text-primary)] mb-1.5">
              راهنمای شروع:
            </div>
            <ul className="space-y-1 text-[var(--fiori-text-secondary)] text-[11px]">
              {finalSteps.map((step, sIdx) => (
                <li key={sIdx} className="flex items-start gap-2">
                  <span className="text-[var(--fiori-brand)] shrink-0">•</span>
                  <span>{step}</span>
                </li>
              ))}
            </ul>
          </div>
        )
      )}

      <div className="flex flex-wrap items-center justify-center gap-2">
        {finalActionLabel && onAction && (
          <button
            type="button"
            onClick={onAction}
            className="sap-btn-emphasized flex items-center gap-1.5 px-3.5 py-1.5 text-xs cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>{finalActionLabel}</span>
          </button>
        )}

        {finalSecondaryLabel && onSecondaryAction && (
          <button
            type="button"
            onClick={onSecondaryAction}
            className="sap-btn-standard flex items-center gap-1.5 px-3.5 py-1.5 text-xs cursor-pointer"
          >
            <RefreshCw className="w-3.5 h-3.5 text-[var(--fiori-brand)]" />
            <span>{finalSecondaryLabel}</span>
          </button>
        )}
      </div>
    </div>
  );
};
