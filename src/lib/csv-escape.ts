/**
 * Guard a CSV cell or header against spreadsheet formula injection (OWASP):
 * text a spreadsheet would run as a formula gets a leading apostrophe.
 * Quoting, and doubling of quotes, is left to the CSV writer (json2csv), which
 * does both for every string. Doing it here as well put literal quotes
 * around any text with a comma in it.
 */
export function escapeCsvCell(value: unknown): string {
  if (value === null || value === undefined) return ''
  const str = String(value)
  return /^[=+\-@\t\r]/.test(str) ? `'${str}` : str
}
