import { parse } from 'csv-parse/sync';

export interface RosterRow {
  line: number;
  upn: string;
  name: string | null;
  uin: string | null;
}
export interface RosterError {
  line: number | null;
  message: string;
}

const COLUMNS = {
  login: ['uid', 'netid', 'username', 'userid', 'email', 'emailaddress'],
  uin: ['uin'],
  name: ['name', 'fullname', 'studentname'],
  first: ['firstname', 'preferredfirstname'],
  last: ['lastname', 'surname'],
};

/** Turns "Netid", "netid@illinois.edu" or similar into a full lowercase login name. */
export function normalizeUpn(raw: string): string | null {
  const value = raw.trim().toLowerCase();
  const upn = value.includes('@') ? value : `${value}@illinois.edu`;
  return /^[a-z0-9][a-z0-9._-]*@[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(upn) ? upn : null;
}

export function parseRoster(csv: string): { rows: RosterRow[]; errors: RosterError[] } {
  let records: { record: string[]; info: { lines: number } }[];
  try {
    records = parse(csv, { bom: true, info: true, trim: true, skip_empty_lines: true, relax_column_count: true }) as never;
  } catch (err) {
    return { rows: [], errors: [{ line: null, message: `Could not read the file as CSV: ${(err as Error).message}` }] };
  }
  const header = (records.shift()?.record ?? []).map((h) => h.toLowerCase().replace(/[^a-z]/g, ''));
  // Aliases are in order of preference: a NetID column beats an email column.
  const find = (names: string[]) => names.map((n) => header.indexOf(n)).find((i) => i >= 0) ?? -1;
  const col = {
    login: find(COLUMNS.login), uin: find(COLUMNS.uin), name: find(COLUMNS.name),
    first: find(COLUMNS.first), last: find(COLUMNS.last),
  };
  if (col.login < 0) {
    return { rows: [], errors: [{ line: 1, message: 'The first row needs a NetID, UID, Username or Email column.' }] };
  }

  const rows: RosterRow[] = [];
  const errors: RosterError[] = [];
  const seen = new Map<string, number>();
  for (const { record, info } of records) {
    const line = info.lines;
    const get = (i: number) => (i >= 0 ? (record[i] ?? '') : '');
    if (record.every((v) => v === '')) continue;
    if (record.length !== header.length) {
      errors.push({ line, message: `Expected ${header.length} columns but found ${record.length}.` });
      continue;
    }
    const upn = normalizeUpn(get(col.login));
    if (!upn) {
      errors.push({ line, message: `"${get(col.login)}" is not a valid NetID.` });
      continue;
    }
    const uin = get(col.uin) || null;
    if (uin && !/^\d{9}$/.test(uin)) {
      errors.push({ line, message: `The UIN for ${upn} must be 9 digits.` });
      continue;
    }
    const earlier = seen.get(upn);
    if (earlier) {
      errors.push({ line, message: `${upn} is already on line ${earlier}.` });
      continue;
    }
    seen.set(upn, line);
    const name = get(col.name) || [get(col.first), get(col.last)].filter(Boolean).join(' ') || null;
    rows.push({ line, upn, name, uin });
  }
  if (!rows.length && !errors.length) errors.push({ line: null, message: 'The file has no students in it.' });
  return { rows, errors };
}
