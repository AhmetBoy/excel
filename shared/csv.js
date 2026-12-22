// CSV text for Excel.

/** One cell, quoted when it holds a separator, quote or line break. */
export function csvCell(value) {
  const text = String(value ?? '');
  return /[",;\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

// Text from other sites (titles, tickets) must not run as an Excel formula.
function excelCell(value) {
  return csvCell(typeof value === 'string' && /^[=+\-@\t]/.test(value) ? `'${value}` : value);
}

/**
 * CSV that Turkish Excel opens in columns: ";" separated, with a BOM for ç/ğ/ş.
 * @param {Array<[string, string]>} columns - [row key, header]
 * @param {object[]} rows
 */
export function toExcelCsv(columns, rows) {
  const lines = [columns.map(([, header]) => csvCell(header)).join(';')];
  for (const row of rows) lines.push(columns.map(([key]) => excelCell(row[key])).join(';'));
  return `\uFEFF${lines.join('\r\n')}\r\n`;
}
