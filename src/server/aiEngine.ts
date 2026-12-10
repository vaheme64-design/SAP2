import { AiActionPayload, AiSettings } from '../types/ai';
import { Part, WarehouseDefinition } from '../types/inventory';

// Persian digit to English converter
export function convertPersianDigitsToEnglish(str: string): string {
  const persianDigits = ['۰', '۱', '۲', '۳', '۴', '۵', '۶', '۷', '۸', '۹'];
  const arabicDigits = ['٠', '١', '٢', '٣', '٤', '٥', '٦', '٧', '٨', '٩'];
  let res = str;
  for (let i = 0; i < 10; i++) {
    res = res.replace(new RegExp(persianDigits[i], 'g'), i.toString());
    res = res.replace(new RegExp(arabicDigits[i], 'g'), i.toString());
  }
  return res;
}

export function normalizePersianText(str: string): string {
  return convertPersianDigitsToEnglish(str)
    .replace(/ي/g, 'ی')
    .replace(/ك/g, 'ک')
    .replace(/ۀ/g, 'ه')
    .replace(/\u200c/g, ' ')
    .replace(/[^\p{L}\p{N}\-_.\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

const PERSIAN_STOP_WORDS = new Set([
  'پیگیری',
  'ردیابی',
  'زنجیره',
  'دستور',
  'تولید',
  'ساخت',
  'قطعه',
  'فطعه',
  'در',
  'خط',
  'پرس',
  'وضعیت',
  'گزارش',
  'تحلیل',
  'بررسی',
  'برای',
  'روی',
  'این',
  'آن',
  'که',
  'از',
  'به',
  'با',
  'و',
  'را',
  'جدید',
  'صدور',
  'ایجاد',
  'ثبت',
  'موجودی',
  'انبار',
  'کالا',
  'مواد',
  'ورق',
  'رول',
  'کلاف',
  'چقدر',
  'چرا',
  'چیست',
  'کجا',
  'رسیده',
  'مشاهده',
  'نمایش',
  'بده',
  'کن',
  'شود',
  'است',
  'داریم',
  'مجموعه',
]);

export function extractSignificantTokens(rawText: string): string[] {
  const norm = normalizePersianText(rawText);
  return Array.from(
    new Set(
      norm
        .split(' ')
        .map(t => t.trim())
        .filter(t => t.length >= 2 && !PERSIAN_STOP_WORDS.has(t))
    )
  );
}

/**
 * Scores parts in catalog against normalized Persian text so specific part names
 * (e.g. «براکت لوله ترمز») accurately outrank generic partial matches
 * (e.g. «مجموعه براکت ضدسرقت رایانه موتور»).
 */
export function findBestMatchingPart(rawText: string, partsCatalog: Part[]): Part | undefined {
  const normQuery = normalizePersianText(rawText);
  const queryTokens = extractSignificantTokens(rawText);
  if (!normQuery || partsCatalog.length === 0) return undefined;

  let bestPart: Part | undefined;
  let bestScore = 0;

  for (const part of partsCatalog) {
    const normCode = normalizePersianText(part.code || '');
    const normName = normalizePersianText(part.name || '');
    const normGrade = normalizePersianText(part.materialGrade || '');

    let score = 0;
    // Exact code or full name match wins immediately
    if (normCode && normCode.length >= 3 && normQuery.includes(normCode)) {
      score += 120;
    }
    if (normName && normName.length >= 4 && normQuery.includes(normName)) {
      score += 100;
    }
    if (normGrade && normGrade.length >= 3 && normQuery.includes(normGrade)) {
      score += 45;
    }

    // Token overlap scoring (weighted by specificity & coverage)
    const partTokens = extractSignificantTokens(`${part.name} ${part.code} ${part.materialGrade || ''}`);
    if (queryTokens.length > 0 && partTokens.length > 0) {
      let matchedCount = 0;
      let exactTokenBonus = 0;
      for (const qt of queryTokens) {
        const hasExact = partTokens.some(pt => pt === qt);
        const hasPartial = !hasExact && qt.length >= 3 && partTokens.some(pt => pt.includes(qt) || qt.includes(pt));
        if (hasExact) {
          matchedCount += 1;
          // Distinctive non-generic words like «ترمز» or «لوله» get high bonus
          exactTokenBonus += qt === 'براکت' ? 10 : 28;
        } else if (hasPartial) {
          matchedCount += 0.6;
          exactTokenBonus += 10;
        }
      }
      if (matchedCount > 0) {
        const queryCoverage = matchedCount / queryTokens.length;
        const partCoverage = matchedCount / partTokens.length;
        score += exactTokenBonus + queryCoverage * 35 + partCoverage * 20;
      }
    }

    if (score > bestScore) {
      bestScore = score;
      bestPart = part;
    }
  }

  // Require a meaningful threshold so unrelated queries don't grab a random part
  return bestScore >= 28 ? bestPart : undefined;
}

export interface LiveErpCommandContext {
  liveFacts: string[];
  matchedMo?: { id: string; moNumber: string; partName: string; partCode: string; status: string };
  matchedPart?: { id: string; code: string; name: string };
  matchedMachine?: { code: string; name: string; status: string };
  searchHint?: string;
}

/**
 * Intelligent Local Offline NLP Rule Engine
 * Fixed intent priority: Tracking / Tracing / Analysis ALWAYS outranks MO creation.
 * Never fabricates unrelated hardcoded part names.
 */
export function processLocalNlpCommand(
  promptText: string,
  partsCatalog: Part[],
  _warehouses: WarehouseDefinition[],
  liveCtx?: LiveErpCommandContext
): AiActionPayload {
  const rawText = promptText.trim();
  const normalizedText = normalizePersianText(rawText);

  // 1. Detect Intent with strict priority (Track / Query / Analysis FIRST!)
  const hasTrackVerb =
    /پیگیری|ردیابی|زنجیره|وضعیت\s*دستور|کد\s*پیگیری|کجا\s*رسیده|چه\s*خبر|مراحل\s*تولید|در\s*خط\s*پرس|توقفات|گلوگاه|تحلیل|علت|چرا/i.test(
      rawText
    );
  const hasCreateVerb = /صدور|ایجاد|ثبت|جدید|بساز|باز\s*کن\s*فرم\s*صدور|ایجاد\s*دستور/i.test(rawText);
  const hasMoNoun = /دستور\s*تولید|دستور\s*ساخت|برنامه\s*تولید|\bmo\b|mo-[0-9]+|mp-[0-9]+/i.test(normalizedText);

  const isTrackOrder = hasTrackVerb && (hasMoNoun || /قطعه|فطعه|خط\s*پرس|ایستگاه|سفارش|زنجیره/i.test(rawText));
  const isHeatTrace = /شماره\s*ذوب|ذوب|هیت|heat|شجره\s*نامه|ذوب\s*ساپکو/i.test(rawText);
  const isCreateMo = hasCreateVerb && hasMoNoun && !hasTrackVerb;

  const isExplicitReceipt =
    /رسید\s*انبار|رسید\s*کالا|ورود\s*ورق|ورود\s*کالا|پذیرش\s*انبار|خرید\s*ورق|تحویل\s*به\s*انبار/i.test(rawText) ||
    (/رسید|ورود/i.test(rawText) && !isCreateMo && !isTrackOrder);
  const isExplicitIssue =
    /حواله\s*خروج|خروج\s*از\s*انبار|مصرف\s*ورق|تحویل\s*به\s*پرس|ارسال\s*به\s*ساپکو/i.test(rawText) ||
    (/حواله|خروج/i.test(rawText) && !isCreateMo && !isTrackOrder);
  const isReorderCheck = /کسری|نقطه\s*سفارش|کمبود|سفارش\s*گذاری|بحرانی|آلارم/i.test(rawText);
  const isStockQuery = /موجودی|چقدر\s*داریم|استعلام|موجود/i.test(rawText) && !isExplicitReceipt && !isExplicitIssue;
  const isNavigate = /برو\s*به|باز\s*کن|نمایش\s*بده|صفحه|ماژول/i.test(rawText);

  // 2. Extract Numbers (Quantity / Weight)
  let extractedQuantity: number | undefined;
  const qtyMatch = normalizedText.match(
    /(?:وزن\s*[:=]?\s*|تعداد\s*[:=]?\s*|تیراژ\s*[:=]?\s*)?([0-9]+(?:[.,][0-9]+)?)\s*(?:کیلوگرم|کیلو|تن|عدد|kg|pcs)/i
  );
  if (qtyMatch && qtyMatch[1]) {
    const parsed = parseFloat(qtyMatch[1].replace(/,/g, ''));
    if (!isNaN(parsed) && parsed > 0) {
      extractedQuantity = /تن/i.test(rawText) && parsed < 100 ? parsed * 1000 : parsed;
    }
  }

  // 3. Extract Coil Pack Number
  let extractedCoilPack: string | undefined;
  const coilPackMatch = normalizedText.match(/(?:کویل\s*پک|کویلپک|پک|coil\s*pack|cp)\s*[:=]?\s*([a-z0-9\-_]+)/i);
  if (coilPackMatch && coilPackMatch[1]) {
    extractedCoilPack = coilPackMatch[1].toUpperCase();
    if (!extractedCoilPack.startsWith('CP-') && /^[0-9]/.test(extractedCoilPack)) {
      extractedCoilPack = `CP-${extractedCoilPack}`;
    }
  } else {
    const directCp = normalizedText.match(/\b(cp-[a-z0-9-]+)\b/i);
    if (directCp) extractedCoilPack = directCp[1].toUpperCase();
  }

  // 4. Extract Heat Number
  let extractedHeatNumber: string | undefined;
  const heatMatch = normalizedText.match(/(?:ذوب|شماره\s*ذوب|هیت|heat)\s*[:=]?\s*([a-z0-9\-_]+)/i);
  if (heatMatch && heatMatch[1]) {
    extractedHeatNumber = heatMatch[1].toUpperCase();
  }

  // 5. Match Part accurately
  const matchedPart = findBestMatchingPart(rawText, partsCatalog);
  const resolvedPartName = liveCtx?.matchedMo?.partName || liveCtx?.matchedPart?.name || matchedPart?.name;
  const resolvedPartCode = liveCtx?.matchedMo?.partCode || liveCtx?.matchedPart?.code || matchedPart?.code;
  const resolvedSearch = liveCtx?.matchedMo?.moNumber || resolvedPartCode || resolvedPartName || liveCtx?.searchHint;

  // 6. Detect Warehouse & Ownership
  const isSapco = /ساپکو|sapco/i.test(rawText);
  const isCustomer = /مشتری|ایران خودرو|سایپا/i.test(rawText);
  const ownership = isCustomer ? 'CUSTOMER_SUPPLIED' : isSapco ? 'SAPCO_SUPPLIER_OWNED' : 'COMPANY_OWNED';

  const factsSummary =
    liveCtx && liveCtx.liveFacts.length > 0
      ? liveCtx.liveFacts.join('\n')
      : undefined;

  // 7. Route accurately
  if (isTrackOrder) {
    const targetLabel = liveCtx?.matchedMo
      ? `${liveCtx.matchedMo.moNumber} (${liveCtx.matchedMo.partName})`
      : resolvedPartName || 'قطعه درخواستی';
    return {
      actionType: 'OPEN_TRACK_ORDER',
      targetTab: 'production',
      targetSubTab: 'MANUFACTURING_ORDERS_LIST',
      moId: liveCtx?.matchedMo?.id,
      docQuery: resolvedSearch,
      matchedPartName: resolvedPartName,
      liveFacts: liveCtx?.liveFacts || [],
      analysisText: factsSummary,
      isImportant: Boolean(liveCtx?.liveFacts?.length),
      suggestedCategory: 'ردیابی زنجیره تولید',
      message: liveCtx?.liveFacts?.length
        ? `گزارش زنده زنجیره تولید برای «${targetLabel}» استخراج شد. می‌توانید جزئیات را مطالعه یا مستقیماً به کارت دستور تولید منتقل شوید.`
        : `ردیابی و پیگیری زنجیره دستور تولید برای «${targetLabel}» آماده است. هیچ دستور ساخت منطبق دیگری با عنوان نامرتبط جایگزین نشد.`,
    };
  }

  if (isHeatTrace) {
    return {
      actionType: 'OPEN_HEAT_TRACEABILITY',
      targetTab: 'sapco',
      docQuery: extractedHeatNumber,
      liveFacts: liveCtx?.liveFacts || [],
      analysisText: factsSummary,
      message: `هدایت به ماژول شجره‌نامه شماره ذوب (${extractedHeatNumber || 'کلاف‌های ساپکو'}).`,
    };
  }

  if (isCreateMo) {
    const partLabel = resolvedPartName || 'قطعه انتخابی شما';
    const qtyText = extractedQuantity ? `${extractedQuantity.toLocaleString('fa-IR')} عدد` : 'تیراژ دلخواه';
    return {
      actionType: 'OPEN_CREATE_MO',
      targetTab: 'production',
      targetSubTab: 'MANUFACTURING_ORDERS_LIST',
      docQuery: resolvedPartCode,
      matchedPartName: resolvedPartName,
      liveFacts: liveCtx?.liveFacts || [],
      message: `فرم صدور دستور تولید جدید (MO) برای «${partLabel}» با تیراژ ${qtyText} آماده انتقال است.`,
    };
  }

  if (isExplicitReceipt) {
    const partName = resolvedPartName || 'کالای انتخابی';
    const qtyText = extractedQuantity
      ? `${extractedQuantity.toLocaleString('fa-IR')} ${matchedPart?.unit || 'کیلوگرم'}`
      : 'مشخص‌نشده';
    return {
      actionType: 'OPEN_RECEIPT',
      targetTab: 'inventory',
      targetSubTab: 'MOVEMENT',
      message: `فرم رسید کالا برای «${partName}» با مقدار ${qtyText} آماده شد. لطفاً اطلاعات را بازبینی و تایید فرمایید.`,
      prefillReceipt: {
        subType: isSapco ? 'SAPCO_MATERIAL' : isCustomer ? 'CUSTOMER_SUPPLIED' : 'SUPPLIER_PURCHASE',
        partId: matchedPart?.id,
        partCode: resolvedPartCode,
        partName: resolvedPartName,
        quantity: extractedQuantity || 1000,
        unit: matchedPart?.unit || 'KG',
        coilPackNumber: extractedCoilPack,
        heatNumber: extractedHeatNumber,
        warehouseId: 'WH-RAW',
        locationCode: 'LOC-RAW-A1',
        ownership: ownership as any,
        referenceNumber: `REC-${Date.now().toString().slice(-4)}`,
        notes: `ایجاد شده با دستیار هوشمند: «${rawText}»`,
      },
    };
  }

  if (isExplicitIssue) {
    const partName = resolvedPartName || 'کالای انتخابی';
    const qtyText = extractedQuantity
      ? `${extractedQuantity.toLocaleString('fa-IR')} ${matchedPart?.unit || 'کیلوگرم'}`
      : 'مشخص‌نشده';
    return {
      actionType: 'OPEN_ISSUE',
      targetTab: 'inventory',
      targetSubTab: 'MOVEMENT',
      message: `فرم حواله خروج برای «${partName}» با مقدار ${qtyText} آماده شد. لطفاً انبار مقصد را بررسی و تایید فرمایید.`,
      prefillIssue: {
        partId: matchedPart?.id,
        partCode: resolvedPartCode,
        partName: resolvedPartName,
        quantity: extractedQuantity || 500,
        unit: matchedPart?.unit || 'KG',
        warehouseId: 'WH-RAW',
        targetWarehouseId: 'WH-WIP-STAMP',
        issuePurpose: 'PRODUCTION_LINE',
        notes: `حواله با دستیار هوشمند: «${rawText}»`,
      },
    };
  }

  if (isReorderCheck) {
    return {
      actionType: 'CHECK_REORDER',
      targetTab: 'inventory',
      targetSubTab: 'ALERTS',
      liveFacts: liveCtx?.liveFacts || [],
      analysisText: factsSummary,
      message: 'هدایت به بخش هشدارهای نقطه سفارش و کسری موجودی کالاها.',
    };
  }

  if (isStockQuery) {
    return {
      actionType: 'QUERY_STOCK',
      targetTab: 'inventory',
      targetSubTab: 'INQUIRY',
      docQuery: resolvedSearch,
      matchedPartName: resolvedPartName,
      liveFacts: liveCtx?.liveFacts || [],
      analysisText: factsSummary,
      message: resolvedPartName
        ? `استعلام موجودی زنده برای «${resolvedPartName}» آماده شد.`
        : 'هدایت به بخش استعلام موجودی لحظه‌ای انبارها.',
      queryResults: {
        summary: factsSummary || 'اطلاعات موجودی کالا در انبارها و خطوط تولید آماده گردید.',
        items: matchedPart
          ? [{ code: matchedPart.code, name: matchedPart.name, stock: matchedPart.minStock || 0, unit: matchedPart.unit }]
          : [],
      },
    };
  }

  if (isNavigate) {
    if (/ماشین|دستگاه|پرس/i.test(rawText)) {
      return { actionType: 'NAVIGATE', targetTab: 'machines', message: 'انتقال به بخش ماشین‌آلات، پرس‌ها و ظرفیت‌سنجی.' };
    }
    if (/برنامه|تولید|برنامه ریزی/i.test(rawText)) {
      return { actionType: 'NAVIGATE', targetTab: 'planning', message: 'انتقال به بخش برنامه‌ریزی تولید و سفارشات.' };
    }
    if (/گزارش|کاردکس/i.test(rawText)) {
      return { actionType: 'NAVIGATE', targetTab: 'reports', message: 'انتقال به بخش گزارشات مدیریتی و کاردکس.' };
    }
    if (/پایه|کاتالوگ|اطلاعات پایه/i.test(rawText)) {
      return { actionType: 'NAVIGATE', targetTab: 'master_data', message: 'انتقال به هاب تعاریف و اطلاعات پایه.' };
    }
    if (/ساپکو/i.test(rawText)) {
      return { actionType: 'NAVIGATE', targetTab: 'sapco', message: 'انتقال به بخش قراردادها و حساب امانی ساپکو.' };
    }
  }

  return {
    actionType: 'ANALYSIS_ANSWER',
    liveFacts: liveCtx?.liveFacts || [],
    analysisText: factsSummary,
    docQuery: resolvedSearch,
    matchedPartName: resolvedPartName,
    message: factsSummary
      ? `داده‌های مرتبط برای «${rawText}» از سامانه استخراج شد.`
      : `مورد منطبقی برای «${rawText}» یافت نشد. نام دقیق‌تر قطعه یا کد دستور تولید (MO) را ذکر کنید.`,
  };
}

/**
 * Factory ERP Command & Grounded Analysis Dispatcher
 * Always prefers live server-side Gemini (gemini-4-hydrogen) grounded with real PostgreSQL records.
 */
export async function executeAiCommand(
  prompt: string,
  settings: AiSettings,
  partsCatalog: Part[],
  warehouses: WarehouseDefinition[],
  liveCtx?: LiveErpCommandContext
): Promise<AiActionPayload> {
  const apiKey = process.env.GEMINI_API_KEY;
  const forceOffline = settings?.provider === 'LOCAL_NLP';

  // Compute deterministic baseline first so intent & matched DB records are accurate
  const localBaseline = processLocalNlpCommand(prompt, partsCatalog, warehouses, liveCtx);

  if (forceOffline || !apiKey) {
    return localBaseline;
  }

  try {
    const { GoogleGenAI, Type } = await import('@google/genai');
    const ai = new GoogleGenAI({
      apiKey,
      httpOptions: {
        headers: {
          'User-Agent': 'aistudio-build',
        },
      },
    });

    const topMatchedParts = partsCatalog
      .filter(p => {
        const tokens = extractSignificantTokens(prompt);
        const normP = normalizePersianText(`${p.name} ${p.code} ${p.materialGrade || ''}`);
        return tokens.some(t => normP.includes(t));
      })
      .slice(0, 12)
      .map(p => ({ code: p.code, name: p.name, unit: p.unit, grade: p.materialGrade || '' }));

    const systemInstruction = [
      'شما دستیار هوشمند و تحلیل‌گر دقیق سامانه ERP کارخانه قطعه‌سازی (پرسکاری و تولید قطعات خودرو) هستید.',
      'قوانین قطعی و بدون استثنا:',
      '1. اگر کاربر درخواست «پیگیری»، «ردیابی»، «وضعیت»، «زنجیره»، «تحلیل»، «علت» یا «گزارش» کرد، هرگز actionType را OPEN_CREATE_MO نگذارید! برای پیگیری دستور ساخت از OPEN_TRACK_ORDER و برای تحلیل/پاسخ پرسش از ANALYSIS_ANSWER استفاده کنید.',
      '2. فقط زمانی OPEN_CREATE_MO برگردانید که کاربر صراحتاً درخواست «صدور/ایجاد/ثبت دستور تولید جدید» کرده باشد.',
      '3. هرگز نام یک قطعه بی‌ربط را جایگزین قطعه خواسته‌شده توسط کاربر نکنید. اگر در داده‌های زنده هیچ دستور ساخت یا قطعه‌ای دقیقاً مطابق درخواست کاربر پیدا نشد، صادقانه در analysisText اعلام کنید که رکوردی با این نام ثبت نشده یا نزدیک‌ترین موارد واقعی را لیست کنید.',
      '4. analysisText را به زبان فارسی حرفه‌ای، دقیق، ساختاریافته و صرفاً مبتنی بر داده‌های زنده پایگاه داده بنویسید (شماره MOها، وضعیت گام‌های OP، موجودی آزاد، ایستگاه‌ها و اقدام پیشنهادی).',
      '5. اگر پاسخ شامل تشخیص گلوگاه، کسری مهم، تأخیر بحرانی یا تحلیل زنجیره تولید مهم است، isImportant را true بگذارید تا کاربر بتواند آن را در بایگانی تحلیل‌های مهم ذخیره کند.',
    ].join('\n');

    const userContent = [
      `پرسش یا دستور کاربر:\n${prompt}`,
      liveCtx && liveCtx.liveFacts.length > 0
        ? `\nداده‌های زنده استخراج‌شده از پایگاه داده PostgreSQL (مرجع قطعی حقیقت):\n- ${liveCtx.liveFacts.join('\n- ')}`
        : '\nدر پایگاه داده PostgreSQL رکورد کاملاً منطبقی برای کلمات کلیدی این پرسش یافت نشد.',
      topMatchedParts.length > 0
        ? `\nاقلام مشابه موجود در کاتالوگ:\n${JSON.stringify(topMatchedParts)}`
        : '',
    ]
      .filter(Boolean)
      .join('\n');

    const response = await ai.models.generateContent({
      model: 'gemini-4-hydrogen',
      contents: userContent,
      config: {
        systemInstruction,
        responseMimeType: 'application/json',
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            actionType: {
              type: Type.STRING,
              description:
                'One of: ANALYSIS_ANSWER, OPEN_TRACK_ORDER, OPEN_CREATE_MO, OPEN_RECEIPT, OPEN_ISSUE, OPEN_HEAT_TRACEABILITY, CHECK_REORDER, QUERY_STOCK, NAVIGATE',
            },
            message: {
              type: Type.STRING,
              description: 'Short 1-2 sentence Persian summary headline.',
            },
            analysisText: {
              type: Type.STRING,
              description: 'Detailed grounded Persian answer citing exact live MO numbers, OP stages, stock figures, and actionable recommendations.',
            },
            isImportant: {
              type: Type.BOOLEAN,
              description: 'True if this analysis contains actionable production/bottleneck/shortage insights worth archiving.',
            },
            suggestedCategory: {
              type: Type.STRING,
              description: 'Short Persian category like ردیابی زنجیره تولید, تحلیل گلوگاه, موجودی و MRP, یا ظرفیت ایستگاه.',
            },
          },
          required: ['actionType', 'message', 'analysisText'],
        },
      },
    });

    if (response.text) {
      const parsed = JSON.parse(response.text.trim()) as Partial<AiActionPayload>;
      const allowedTypes = new Set([
        'ANALYSIS_ANSWER',
        'OPEN_TRACK_ORDER',
        'OPEN_CREATE_MO',
        'OPEN_RECEIPT',
        'OPEN_ISSUE',
        'OPEN_TRANSFER',
        'OPEN_RETURN',
        'OPEN_HEAT_TRACEABILITY',
        'NAVIGATE',
        'CHECK_REORDER',
        'QUERY_STOCK',
        'UNKNOWN',
      ]);

      let finalActionType =
        parsed.actionType && allowedTypes.has(parsed.actionType)
          ? parsed.actionType
          : localBaseline.actionType;

      // Hard safety guard: never allow OPEN_CREATE_MO when user asked to track/trace/analyze
      if (
        finalActionType === 'OPEN_CREATE_MO' &&
        /پیگیری|ردیابی|زنجیره|وضعیت|تحلیل|علت|چرا/i.test(prompt)
      ) {
        finalActionType = 'OPEN_TRACK_ORDER';
      }

      return {
        ...localBaseline,
        actionType: finalActionType,
        message: parsed.message || localBaseline.message,
        analysisText: parsed.analysisText || localBaseline.analysisText,
        isImportant: typeof parsed.isImportant === 'boolean' ? parsed.isImportant : true,
        suggestedCategory: parsed.suggestedCategory || localBaseline.suggestedCategory || 'تحلیل هوشمند تولید',
        liveFacts: liveCtx?.liveFacts || localBaseline.liveFacts || [],
        modelUsed: 'gemini-4-hydrogen',
      };
    }
  } catch (err) {
    console.warn('[AI Command] Gemini call warning, falling back with accurate live facts:', err);
  }

  return localBaseline;
}

export interface CopilotBottleneckContext {
  keyIdentifier: string;
  subject?: string;
  actionContext: string;
  moduleLabel?: string;
  entityType?: string;
  severity?: 'normal' | 'shortage' | 'delay';
  severityLabel?: string;
  metricSummary?: string;
  userQuestion?: string;
  liveFacts: string[];
}

/**
 * Context-aware Copilot Bottleneck Analyzer powered by server-side Gemini (gemini-4-hydrogen).
 * Propagates real API errors cleanly without masking them with fake outputs.
 */
export async function analyzeBottleneckWithGemini(
  ctx: CopilotBottleneckContext
): Promise<{ analysis: string; model: string }> {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    throw new Error(
      'کلید GEMINI_API_KEY در تنظیمات سرور (Settings > Secrets) پیکربندی نشده است.'
    );
  }

  const { GoogleGenAI } = await import('@google/genai');
  const ai = new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });

  const systemInstruction = [
    'شما دستیار هوشمند تولید و زنجیره تامین (Copilot) در سامانه ERP کارخانه قطعه‌سازی خودرو (پرسکاری و مونتاژ) هستید.',
    'پاسخ را دقیق، شفاف، عملیاتی و به زبان فارسی بنویسید (حداکثر ۶ تا ۱۰ خط).',
    'ساختار پاسخ:',
    '۱. تشخیص دقیق وضعیت بر اساس داده‌های زنده ارائه‌شده از پایگاه داده.',
    '۲. گلوگاه، اثر اجرایی یا وضعیت زنجیره تولید.',
    '۳. ۲ تا ۳ اقدام فوری و قابل اجرا در سامانه.',
    'هرگز عدد، نام قطعه یا رکوردی خارج از داده‌های واقعی ارائه‌شده اختراع نکنید. اگر رکورد منطبقی در پایگاه داده یافت نشده بود، دقیقاً و صادقانه همین را اعلام کنید.',
  ].join('\n');

  const userPrompt = [
    `موضوع یا زمینه بررسی: ${ctx.keyIdentifier}${ctx.subject ? ` (${ctx.subject})` : ''} — ${ctx.actionContext}`,
    ctx.moduleLabel ? `بخش سامانه: ${ctx.moduleLabel}` : '',
    ctx.severity && ctx.severity !== 'normal'
      ? `وضعیت حساسیت: ${ctx.severity === 'shortage' ? 'کسری مواد/سهمیه' : 'تأخیر یا توقف خط'}${ctx.severityLabel ? ` (${ctx.severityLabel})` : ''}`
      : '',
    ctx.metricSummary ? `خلاصه لحظه‌ای: ${ctx.metricSummary}` : '',
    ctx.liveFacts.length > 0
      ? `داده‌های زنده مرتبط از پایگاه داده ERP:\n- ${ctx.liveFacts.join('\n- ')}`
      : 'داده مرتبط دقیقی برای این کلمات کلیدی در پایگاه داده یافت نشد.',
    ctx.userQuestion ? `سوال یا درخواست کاربر: ${ctx.userQuestion}` : 'این وضعیت را تحلیل کن و اقدام فوری پیشنهاد بده.',
  ]
    .filter(Boolean)
    .join('\n');

  const response = await ai.models.generateContent({
    model: 'gemini-4-hydrogen',
    contents: userPrompt,
    config: {
      systemInstruction,
    },
  });

  const text = (response.text || '').trim();
  if (!text) {
    throw new Error('پاسخی از مدل هوشمند دریافت نشد.');
  }

  return {
    analysis: text,
    model: 'gemini-4-hydrogen',
  };
}
