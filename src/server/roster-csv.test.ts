import { expect, test } from 'vitest';

import { parseRoster } from './roster-csv.ts';

test('reads common column names, quotes, a byte-order mark and Windows line endings', () => {
  const { rows, errors } = parseRoster('\uFEFFNet ID,UIN,Last Name,First Name\r\nAda1,000000001,"Love, Jr.",Ada\r\n');
  expect(errors).toEqual([]);
  expect(rows).toEqual([{ line: 2, upn: 'ada1@illinois.edu', uin: '000000001', name: 'Ada Love, Jr.' }]);
});

test('prefers the UID column to an email column', () => {
  expect(parseRoster('Email,UID\nnick@gmail.com,ada1@illinois.edu\n').rows[0]?.upn).toBe('ada1@illinois.edu');
});

test('reports each bad line', () => {
  const { rows, errors } = parseRoster('netid,uin\nok1,\nbad id,\nok2,123\nOK1,\nok3\n');
  expect(rows.map((r) => r.upn)).toEqual(['ok1@illinois.edu']);
  expect(errors.map((e) => e.line)).toEqual([3, 4, 5, 6]);
});

test.each([['', 1], ['name,uin\nAda,000000001\n', 1], ['netid\n', null], ['netid\n"open', null]])('rejects unusable file %j', (csv, line) => {
  const { rows, errors } = parseRoster(csv);
  expect(rows).toEqual([]);
  expect(errors).toHaveLength(1);
  expect(errors[0]!.line).toBe(line);
});
