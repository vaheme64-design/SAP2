# گزارش بازرسی و پیاده‌سازی بهبودهای ERP (۲۷ مورد پذیرفته‌شده)

این گزارش وضعیت نهایی اجرای تمامی **۲۷ مورد بهبود پذیرفته‌شده** در دو دسته «تجربه و رابط کاربری (UX-01 تا UX-12)» و «برنامه‌ریزی تولید و کنترل موجودی (PL-01 تا PL-15)» را همراه با فهرست دقیق فایل‌های ایجاد و ویرایش‌شده ثبت می‌کند.

---

## دسته A — تجربه و رابط کاربری (۱۲ مورد)

| کد | عنوان بهبود | وضعیت | خلاصه پیاده‌سازی |
| :--- | :--- | :---: | :--- |
| **UX-01** | پالت فرمان و جست‌وجوی سراسری (Ctrl + K) | **اجرا شده** | جست‌وجوی فازی روی تب‌ها، گزارش‌ها، اقدامات اخیر (`useActivityTrack`) و جست‌وجوی سرور (`/api/search`) با جهت‌دهی کیبورد (↑↓/Enter) و `<Code>` در `GlobalSearchPaletteModal.tsx` و `FioriShellBar.tsx`. |
| **UX-02** | کوچک‌کردن ناوبری از ۲۱ تب به ۷ گروه با پین و اخیر | **اجرا شده** | بازچینش ناوبری به ۷ گروه منطقی (پیشخوان، انبار، برنامه‌ریزی، کف کارخانه، کیفیت/نت، گزارش، تنظیمات) همراه با بخش «سنجاق‌شده‌ها و اخیرها» در `navigationConfig.ts` و `FioriSideNavigation.tsx`. |
| **UX-03** | لایه توکن طراحی واحد و حذف دو Skeleton تکراری | **اجرا شده** | ایجاد `designTokens.ts` (توکن‌های واحد برای ۴ تم ERP)، ادغام Skeleton در `src/components/ui/Skeleton.tsx`، اصلاح تمام ۷ ایمپورت و حذف کامل فایل تکراری `src/components/common/Skeleton.tsx`. |
| **UX-04** | نماهای ذخیره‌شده جدول، انتخاب ستون، تراکم و خروجی اکسل | **اجرا شده** | افزودن ابزار `tableViewPrefs.ts` و ارتقای `FioriDataTable.tsx` برای ذخیره نما به ازای کاربر، نمایش/مخفی‌سازی ستون‌ها، تغییر تراکم (Compact/Comfortable) و خروجی CSV (UTF-8 BOM) فقط از ستون‌های نمایان. |
| **UX-05** | سه‌گانه حالت داده (Loading بالای ۴۰۰ms، خطا با کد و Retry، حالت خالی) | **اجرا شده** | پیاده‌سازی `useDelayedLoading` در `useFocusTrap.ts` و کامپوننت `DataStateView` در `BasePrimitives.tsx` و یکپارچه‌سازی آن در `FioriDataTable.tsx` و صفحات جدید با کد خطای یکتا و دکمه تلاش مجدد. |
| **UX-06** | به‌روزرسانی خوش‌بینانه (Optimistic UI)، Rollback و Undo | **اجرا شده** | افزودن `runOptimisticMutation` در `EnterpriseUxContext.tsx` با اعمال فوری در رابط کاربری، اعلان Undo و بازگشت خودکار در صورت خطای سرور، و استفاده از آن در فرم‌ها و جداول جدید. |
| **UX-07** | مرکز استثناهای زنده (Exception Center) در نوار بالایی | **اجرا شده** | پیاده‌سازی `getActiveExceptions()` در سرور (`/api/planning-control/exceptions`) و کامپوننت `ExceptionCenterPopover.tsx` متصل به زنگوله `FioriShellBar.tsx` با فیلتر شدت، شمارنده خوانده‌نشده و دکمه اقدام مستقیم. |
| **UX-08** | ویرایش درون‌جدولی کیبوردی (Enter / Tab / Shift+Tab / Esc) | **اجرا شده** | ارتقای `FioriDataTable.tsx` برای پشتیبانی از سلول‌های `editable` با جابه‌جایی کیبوردی کامل، اعتبارسنجی لحظه‌ای و بازخورد بصری ذخیره موفق در ردیف، متصل به سیاست (Q,R)، بهای استاندارد و SMED. |
| **UX-09** | قالب رسمی چاپ A4 برای اسناد و گزارش‌های کلیدی | **اجرا شده** | ایجاد کامپوننت `A4PrintDocumentLayout.tsx` با سربرگ رسمی کارخانه، تاریخ شمسی، ارقام فارسی، کدهای فنی `<Code>`، جدول امضا و قوانین `@media print` در `src/index.css`. |
| **UX-10** | استاندارد نمایش کدهای فنی LTR و اعداد یک‌عرض (tabular-nums) | **اجرا شده** | ایجاد کامپوننت پایه `<Code>` در `BasePrimitives.tsx` با جهت چپ‌به‌راست (`dir="ltr"`) و فونت یک‌عرض، و استفاده از آن در جداول، جست‌وجو، استثناها و چاپ رسمی. |
| **UX-11** | دسترسی‌پذیری کیبوردی (Focus Trap) و کنتراست WCAG AA | **اجرا شده** | پیاده‌سازی `useFocusTrap.ts` و اتصال آن به `FioriDialog.tsx`، `GlobalSearchPaletteModal.tsx`، `ExceptionCenterPopover.tsx` و دیالوگ/دراور `EnterpriseUxContext.tsx` همراه با حلقه `:focus-visible` و توکن‌های کنتراست AA. |
| **UX-12** | نمایش شفاف وضعیت صف آفلاین در نوار بالا | **اجرا شده** | ارتقای `SyncStatusWidget.tsx` برای نمایش صریح «n تغییر در انتظار ارسال»، «n خطا در ارسال» و وضعیت «آفلاین · n تغییر در انتظار ارسال». |

---

## دسته B — برنامه‌ریزی تولید و کنترل موجودی (۱۵ مورد)

| کد | عنوان بهبود | وضعیت | خلاصه پیاده‌سازی |
| :--- | :--- | :---: | :--- |
| **PL-01** | سیاست کنترل موجودی (Q,R) با انحراف معیار و سطح سرویس | **اجرا شده** | محاسبه خودکار موجودی اطمینان (SS) و نقطه سفارش (ROP) بر پایه انحراف معیار تقاضا و زمان تأمین و سطح سرویس (۹۰/۹۵/۹۸/۹۹٪) همراه با هشدار انقضای بازبینی پارامتر در `advancedPlanningInventoryService.ts` و `InventoryControlSuiteView.tsx`. |
| **PL-02** | ماتریس ۳×۳ طبقه‌بندی ABC/XYZ با پیشنهاد سیاست خودکار | **اجرا شده** | دسته‌بندی پارتو ABC و ضریب تغییرات XYZ (`AX` تا `CZ`) با ماتریس تعاملی ۳×۳ و پیشنهاد خودکار دوره شمارش، سطح سرویس و الگوریتم پیش‌بینی برای هر سلول. |
| **PL-03** | انتخاب سیاست لات‌سایز به ازای قطعه (L4L / EOQ / MOQ / FOQ) | **اجرا شده** | محاسبه EOQ، حداقل سفارش (MOQ)، مضرب، سقف سفارش و افق تجمیع با امکان ویرایش درون‌جدولی و ذخیره پایدار در پایگاه داده. |
| **PL-04** | پیش‌بینی تقاضای ماهانه با پایش MAPE و Bias و ارسال به MPS | **اجرا شده** | پیاده‌سازی مدل‌های میانگین متحرک، هموارسازی نمایی و فصلی، پایش خطای MAPE و سوگیری Bias، دکمه اصلاح خودکار α و ارسال یک‌کلیکی به MPS در `AdvancedPlanningSuiteView.tsx`. |
| **PL-05** | میز کار دیجیتال چرخه S&OP ماهانه و قفل نسخه MPS | **اجرا شده** | جدول تطبیق ۶ماهه تقاضا، ظرفیت و سودآوری مالی، سناریوهای بستن شکاف (اضافه‌کاری/پیمانکاری/انتقال تقاضا) و ثبت مصوبه با قفل نسخه MPS همراه با نام مسئول و تاریخ. |
| **PL-06** | کنترل ظرفیت سه‌مرحله‌ای (RCCP ← CRP ← Finite Scheduling) | **اجرا شده** | بررسی ظرفیت کلان سالن‌ها (RCCP)، تقویم ظرفیت روزانه شیفتی ماشین‌ها (CRP) و پیشنهاد جابه‌جایی خودکار گلوگاه‌های بالای ۱۰۰٪ (Finite Scheduling). |
| **PL-07** | ماتریس تعویض قالب SMED و بهینه‌ساز توالی خانواده قالب | **اجرا شده** | ماتریس قابل‌ویرایش زمان تعویض قالب بین خانواده‌ها و مقایسه توالی اولیه با توالی گروه‌بندی‌شده همراه با نمایش دقیق صرفه‌جویی دقیقه و هزینه (تومان). |
| **PL-08** | سقف کار در جریان (CONWIP / Kanban) و گیت صدور OPEN/HOLD | **اجرا شده** | تعیین سقف WIP برای هر سالن/خط تولید با نمایش زنده وضعیت گیت `OPEN / HOLD` و امکان ویرایش سقف و سیاست انتشار. |
| **PL-09** | پیام‌های استثنای MRP و زنجیره کامل ردیابی تقاضا (Pegging) | **اجرا شده** | تولید پیام‌های استثنا (`EXPEDITE`، `RESCHEDULE_OUT`، `SHORTAGE_URGENT`) با دکمه هدایت مستقیم به صفحه اقدام و نمایش زنجیره `سفارش مشتری ← MPS ← MO/PR ← رسید`. |
| **PL-10** | وضعیت سه‌گانه موجودی و قفل سیستمی حواله | **اجرا شده** | تفکیک موجودی `UNRESTRICTED` / `QUALITY_INSPECTION` / `BLOCKED` همراه با دکمه‌های تصمیم کاربری (Usage Decision) و قفل حواله خط برای موجودی‌های QI و Blocked. |
| **PL-11** | شمارش دوره‌ای مبتنی بر ABC و تعدیل با کد علت متصل به ضایعات | **اجرا شده** | برنامه شمارش دوره‌ای بر اساس کلاس ABC، شاخص زنده دقت موجودی (Inventory Accuracy)، فرم ثبت شمارش فیزیکی و کدهای علت تعدیل متصل به پرونده ضایعات. |
| **PL-12** | بهای استاندارد، تحلیل انحرافات، ارزش WIP زنده و سودآوری قرارداد | **اجرا شده** | ویرایش درون‌جدولی بهای مواد/سربار استاندارد و بهای واقعی، محاسبه PPV، انحراف مصرف و کارایی، ارزش‌گذاری لحظه‌ای WIP و جدول سودآوری قراردادها. |
| **PL-13** | چرخه کامل تدارکات (PR ← PO ← رسید چندمرحله‌ای ← تطبیق سه‌طرفه) | **اجرا شده** | صدور سفارش خرید (PO)، ثبت رسید چندمرحله‌ای و فاکتور در فرم تطبیق سه‌طرفه (3-Way Match)، تشخیص اختلاف قیمت/مقدار و محاسبه تعهدات پرداخت‌نشده. |
| **PL-14** | ارزیابی OTIF تأمین‌کنندگان و بازخورد زمان تأمین واقعی به MRP | **اجرا شده** | محاسبه On-Time، In-Full، OTIF و میانگین زمان تأمین واقعی هر تأمین‌کننده با دکمه یک‌کلیکی اعمال زمان تأمین واقعی در پارامترهای MRP قطعات مرتبط. |
| **PL-15** | داشبورد اجرایی شاخص‌های جریان تولید (Flow KPI) | **اجرا شده** | پیاده‌سازی `FlowKpiDashboardView.tsx` شامل ۴ کاشی روند شش‌ماهه (گردش موجودی و DOS، انطباق با برنامه، FPY، نسبت سفارشات معوق) با نمودار روند و چاپ رسمی A4. |

---

## فهرست فایل‌های ایجاد و ویرایش‌شده

### فایل‌های جدید (Created)
- `src/styles/designTokens.ts`
- `src/hooks/useFocusTrap.ts`
- `src/components/ui/BasePrimitives.tsx`
- `src/components/common/A4PrintDocumentLayout.tsx`
- `src/components/fiori/shell/ExceptionCenterPopover.tsx`
- `src/utils/tableViewPrefs.ts`
- `src/server/services/advancedPlanningInventoryService.ts`
- `src/components/inventory/InventoryControlSuiteView.tsx`
- `src/components/planning/AdvancedPlanningSuiteView.tsx`
- `src/components/reports/FlowKpiDashboardView.tsx`
- `docs/INSPECTION_REPORT.md`

### فایل‌های ویرایش‌شده (Modified)
- `src/index.css`
- `src/components/fiori/ui/FioriDialog.tsx`
- `src/components/fiori/ui/FioriDataTable.tsx`
- `src/components/fiori/ui/index.ts`
- `src/components/fiori/shell/FioriShellBar.tsx`
- `src/components/fiori/shell/navigationConfig.ts`
- `src/components/fiori/shell/FioriSideNavigation.tsx`
- `src/components/common/GlobalSearchPaletteModal.tsx`
- `src/components/common/SyncStatusWidget.tsx`
- `src/context/EnterpriseUxContext.tsx`
- `src/context/RouterContext.tsx`
- `src/server/apiRouter.ts`
- `src/components/inventory/InventoryModuleView.tsx`
- `src/components/planning/ProductionPlanningModuleView.tsx`
- `src/components/reports/ManagementReportsModuleView.tsx`
- `src/components/inventory/CustomReportsView.tsx`
- `src/components/maintenance/PlantMaintenanceModuleView.tsx`
- `src/components/planning/ConsumablesForecastView.tsx`
- `src/components/planning/MrpModuleView.tsx`
- `src/components/InventoryReportView.tsx`
- `src/components/reports/OeeModuleView.tsx`
- `src/components/reports/MachineUtilizationView.tsx`

### فایل‌های حذف‌شده (Deleted)
- `src/components/common/Skeleton.tsx` (ادغام در `src/components/ui/Skeleton.tsx` جهت رفع تکرار در UX-03)
