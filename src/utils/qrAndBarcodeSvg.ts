import QRCode from 'qrcode';

/**
 * Offline QR Code & Code-128B 1D Barcode SVG Utilities for KPIMS Shop Floor.
 * Zero external network calls — renders crisp vector graphics for A4 printing & laser/camera scanning.
 */

export interface QrMatrixData {
  size: number;
  pathData: string;
}

/**
 * Generates an ISO/IEC 18004 scannable QR code as a single compact SVG <path> string.
 * Safe for both browser screen previews and @media print PDF output.
 */
export function buildQrSvgPath(payload: string, marginModules = 2): QrMatrixData {
  const safeText = String(payload || 'KPIMS').trim() || 'KPIMS';
  const qr = QRCode.create(safeText, { errorCorrectionLevel: 'M' });
  const modules = qr.modules;
  const count = modules.size;
  const totalSize = count + marginModules * 2;
  const cmds: string[] = [];

  for (let row = 0; row < count; row++) {
    let runStart = -1;
    for (let col = 0; col <= count; col++) {
      const isDark = col < count && Boolean(modules.get(row, col));
      if (isDark && runStart === -1) {
        runStart = col;
      } else if (!isDark && runStart !== -1) {
        const len = col - runStart;
        cmds.push(`M${runStart + marginModules},${row + marginModules}h${len}v1h-${len}z`);
        runStart = -1;
      }
    }
  }

  return {
    size: totalSize,
    pathData: cmds.join(''),
  };
}

/**
 * Standard Code-128B encoding patterns (bar/space widths for values 0..106).
 * Supports ASCII 32..126 (all uppercase/lowercase letters, digits, hyphens, slashes, colons).
 */
const CODE128_PATTERNS: string[] = [
  '212222', '222122', '222221', '121223', '121322', '131222', '122213', '122312', '132212', '221213',
  '221312', '231212', '112232', '122132', '122231', '113222', '123122', '123221', '223211', '221132',
  '221231', '213212', '223112', '312131', '311222', '321122', '321221', '312212', '322112', '322211',
  '212123', '212321', '232121', '111323', '131123', '131321', '112313', '132113', '132311', '211313',
  '231113', '231311', '112133', '112331', '132131', '113123', '113321', '133121', '313121', '211331',
  '231131', '213113', '213311', '213131', '311123', '311321', '331121', '312113', '312311', '332111',
  '314111', '221411', '431111', '111224', '111422', '121124', '121422', '141122', '141221', '112214',
  '112412', '122114', '122411', '142112', '142211', '241211', '221114', '413111', '241112', '134111',
  '111242', '121142', '121241', '114212', '124112', '124211', '411212', '421112', '421211', '212141',
  '214121', '412121', '111143', '111341', '131141', '114113', '114311', '411113', '411311', '113141',
  '114131', '311141', '411131', '211412', '211214', '211232', '2331112',
];

export interface BarcodeSvgData {
  width: number;
  bars: Array<{ x: number; w: number }>;
  sanitizedText: string;
}

/**
 * Generates crisp Code-128B 1D barcode geometry for laser/CCD shop-floor scanners.
 */
export function buildCode128SvgData(rawText: string, quietZone = 10): BarcodeSvgData {
  // Normalize Persian/Arabic numerals to ASCII and keep printable ASCII 32..126
  const normalized = normalizeScannedCode(rawText)
    .replace(/[^\x20-\x7E]/g, '')
    .trim();
  const text = normalized || 'KPIMS';

  const startB = 104;
  const stopCode = 106;
  const codes: number[] = [startB];
  let checksum = startB;

  for (let i = 0; i < text.length; i++) {
    const val = text.charCodeAt(i) - 32;
    const safeVal = val >= 0 && val <= 94 ? val : 0;
    codes.push(safeVal);
    checksum += safeVal * (i + 1);
  }
  codes.push(checksum % 103);
  codes.push(stopCode);

  const bars: Array<{ x: number; w: number }> = [];
  let cursor = quietZone;

  for (const code of codes) {
    const pattern = CODE128_PATTERNS[code] || CODE128_PATTERNS[0];
    for (let i = 0; i < pattern.length; i++) {
      const w = Number(pattern[i]);
      const isBar = i % 2 === 0;
      if (isBar) {
        bars.push({ x: cursor, w });
      }
      cursor += w;
    }
  }

  return {
    width: cursor + quietZone,
    bars,
    sanitizedText: text,
  };
}

/**
 * Normalizes Persian/Arabic digits to Latin digits and strips control characters from barcode wedges.
 */
export function normalizeScannedCode(raw: string): string {
  const persianDigits = '۰۱۲۳۴۵۶۷۸۹';
  const arabicDigits = '٠١٢٣٤٥٦٧٨٩';
  return String(raw || '')
    .replace(/[۰-۹]/g, d => String(persianDigits.indexOf(d)))
    .replace(/[٠-٩]/g, d => String(arabicDigits.indexOf(d)))
    .replace(/[\r\n\t]+/g, '')
    .trim();
}

export function encodeMoQrPayload(moNumber: string): string {
  return `KPIMS:MO:${normalizeScannedCode(moNumber)}`;
}

export function encodeCoilQrPayload(coilSerialOrId: string): string {
  return `KPIMS:COIL:${normalizeScannedCode(coilSerialOrId)}`;
}

export function encodeTransferQrPayload(transferNumber: string): string {
  return `KPIMS:TRF:${normalizeScannedCode(transferNumber)}`;
}

export type ParsedShopFloorScanKind = 'MO' | 'COIL' | 'TRANSFER' | 'GENERIC';

export interface ParsedShopFloorScan {
  kind: ParsedShopFloorScanKind;
  code: string;
  raw: string;
}

export function parseShopFloorScan(input: string): ParsedShopFloorScan {
  const clean = normalizeScannedCode(input);
  const upper = clean.toUpperCase();

  if (upper.startsWith('KPIMS:MO:')) {
    return { kind: 'MO', code: clean.slice(9).trim(), raw: clean };
  }
  if (upper.startsWith('KPIMS:COIL:')) {
    return { kind: 'COIL', code: clean.slice(11).trim(), raw: clean };
  }
  if (upper.startsWith('KPIMS:TRF:')) {
    return { kind: 'TRANSFER', code: clean.slice(10).trim(), raw: clean };
  }
  if (/^MO[-_]/i.test(clean)) {
    return { kind: 'MO', code: clean, raw: clean };
  }
  if (/^TRF[-_]/i.test(clean)) {
    return { kind: 'TRANSFER', code: clean, raw: clean };
  }
  if (/^(COIL|CL|PACK)[-_]/i.test(clean)) {
    return { kind: 'COIL', code: clean, raw: clean };
  }

  return { kind: 'GENERIC', code: clean, raw: clean };
}
