/** Quotes a CSV cell, and stops spreadsheets from running text such as "=1+1" as a formula. */
const cell = (value: string | number) => {
  const text = typeof value === 'string' && /^[=+\-@\t\r]/.test(value) ? `'${value}` : String(value);
  return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
};

/**
 * Canvas's gradebook import format. Students without a session are left out, so that
 * importing never turns a missing score into a zero.
 */
export function canvasCsv(title: string, max: number, sessions: { name: string | null; upn: string; score: number | null }[]): string {
  const rows: (string | number)[][] = [
    ['Student', 'ID', 'SIS User ID', 'SIS Login ID', 'Section', title],
    ['    Points Possible', '', '', '', '', max],
    ...sessions.filter((s) => s.score !== null).map((s) => [s.name ?? s.upn, '', '', s.upn.replace(/@illinois\.edu$/, ''), '', s.score!]),
  ];
  return rows.map((r) => r.map(cell).join(',') + '\r\n').join('');
}
