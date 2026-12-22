import { expect, test } from 'vitest';

import { canvasCsv } from '../server/canvas-csv.ts';
import { questionScore } from './score.ts';

const rubric = [{ id: 1, points: 0.1 }, { id: 2, points: 0.2 }, { id: 3, points: -5 }];

test.each([
  ['not scored yet', null, 0, null],
  ['nothing ticked', [], 0, 0],
  ['adds without rounding noise', [1, 2], 0, 0.3],
  ['never below zero', [1, 3], 0, 0],
  ['never above the maximum', [1, 2], 9, 1],
  ['adjustment', [1], 0.25, 0.35],
])('%s', (_name, ticked, adjustment, expected) => {
  expect(questionScore(1, rubric, ticked, adjustment)).toBe(expected);
});

test('Canvas file quotes text, disarms formulas and leaves out unscored students', () => {
  const csv = canvasCsv('Oral "1"', 5, [
    { name: '=HYPERLINK("x")', upn: 'a1@illinois.edu', score: 0 },
    { name: 'No Score', upn: 'b1@illinois.edu', score: null },
  ]);
  expect(csv).toContain('"Oral ""1"""');
  expect(csv).toContain('"\'=HYPERLINK(""x"")",,,a1,,0');
  expect(csv).not.toContain('No Score');
});
