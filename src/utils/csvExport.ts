/**
 * Neutralizes CSV Formula Injection (DDE / Excel formula execution)
 * by prefixing a single quote (') whenever a string starts with
 * =, +, -, @, TAB (\t), or CR (\r) (including after leading tabs/CRs).
 */
export function sanitizeCsvValue(value: unknown): string {
  if (value === null || value === undefined) return '';
  const str = String(value);
  if (/^[\t\r]*[=+\-@]|^[\t\r]/.test(str)) {
    return `'${str}`;
  }
  return str;
}

/**
 * Exports tabular report data to an Excel-compatible CSV file with UTF-8 BOM
 * for flawless Persian / RTL text rendering in Microsoft Excel,
 * with CSV Formula Injection sanitization on every cell.
 */
export function exportToCsv(
  filename: string,
  headers: string[],
  rows: (string | number | undefined | null)[][]
) {
  const escapeCell = (cell: string | number | undefined | null): string => {
    if (cell === null || cell === undefined) return '""';
    const cellStr = sanitizeCsvValue(cell);
    // Wrap every cell in double quotes and escape internal quotes
    if (cellStr.includes(',') || cellStr.includes('"') || cellStr.includes('\n') || cellStr.includes('\r')) {
      return `"${cellStr.replace(/"/g, '""')}"`;
    }
    return `"${cellStr}"`;
  };

  const headerLine = headers.map(escapeCell).join(',');
  const rowLines = rows.map(row => row.map(escapeCell).join(','));
  const csvContent = [headerLine, ...rowLines].join('\r\n');

  // Prepend UTF-8 Byte Order Mark (BOM) so Excel opens Persian text correctly
  const blob = new Blob(['\uFEFF' + csvContent], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);

  const link = document.createElement('a');
  link.setAttribute('href', url);
  link.setAttribute('download', `${filename}.csv`);
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}
