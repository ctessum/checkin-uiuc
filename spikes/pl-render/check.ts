/** Renders and grades real course questions, and reports timings. */
import assert from 'node:assert/strict';

import { type VariantState, finish, grade, init, makeVariant, render } from './renderer.js';

interface Case {
  qid: string;
  /** Text that must appear in the rendered question. */
  expect: RegExp;
  right: (variant: VariantState) => Record<string, unknown>;
  wrong: (variant: VariantState) => Record<string, unknown>;
  wrongScore?: number;
  /** Some questions put everything in the question panel, so show nothing for a submission. */
  emptySubmissionPanel?: boolean;
}

const answer = (variant: VariantState, name: string) => variant.true_answer[name] as any;

/** Submits the correct option, or a different one, for every multiple-choice part. */
function multipleChoice(variant: VariantState, correct: boolean) {
  return Object.fromEntries(
    Object.entries(variant.true_answer).map(([name, value]: [string, any]) => [
      name,
      correct ? value.key : value.key === 'a' ? 'b' : 'a',
    ]),
  );
}

const cases: Case[] = [
  {
    qid: 'intro_julia_la/preclass/linalg_review',
    expect: /bmatrix[\s\S]*type="radio"/,
    right: (v) => multipleChoice(v, true),
    wrong: (v) => multipleChoice(v, false),
    emptySubmissionPanel: true,
  },
  {
    qid: 'old/constant_floating_point_value',
    expect: /10<sup>-\d+<\/sup>/,
    right: (v) => ({ c: answer(v, 'c') }),
    wrong: () => ({ c: '1e99' }),
  },
  {
    qid: 'old/degree_centrality',
    expect: /for the city [A-Z ]+\?/,
    right: (v) => ({ deg_cen: String(answer(v, 'deg_cen')) }),
    wrong: () => ({ deg_cen: '12345' }),
  },
  {
    qid: 'old/specify_string',
    expect: /type="checkbox"/,
    right: (v) => ({ vpos: answer(v, 'vpos').map((option: any) => option.key) }),
    wrong: (v) => ({ vpos: [answer(v, 'vpos')[0].key] }),
  },
  {
    // Shows a course image, and its own grade() gives everyone full marks.
    qid: 'intro/inclass/motivating_problem',
    expect: /\/files\/course\/no_control\.png/,
    right: () => ({ ans: 'Run an experiment' }),
    wrong: () => ({ ans: 'anything' }),
    wrongScore: 1,
  },
];

const roundTrip = <T>(value: T): T => JSON.parse(JSON.stringify(value));

const start = performance.now();
await init();
console.log(
  `ready ${Math.round(process.uptime() * 1000)} ms after process start ` +
    `(init ${Math.round(performance.now() - start)} ms)`,
);

let failures = 0;
for (const { qid, expect, right, wrong, wrongScore = 0, emptySubmissionPanel = false } of cases) {
  try {
    const timings: Record<string, number> = {};
    const time = async <T>(name: string, fn: () => Promise<T>) => {
      const before = performance.now();
      const result = await fn();
      timings[name] = Math.round(performance.now() - before);
      return result;
    };

    // The round trip proves that a variant can be stored as JSON between requests.
    const variant = roundTrip(await time('variant', () => makeVariant(qid, 'abc123')));
    assert.deepEqual(roundTrip(await makeVariant(qid, 'abc123')), variant, 'seed not repeatable');

    const html = await time('render', () => render(variant));
    assert.match(html.questionHtml, expect);

    const graded = roundTrip(await time('grade', () => grade(variant, right(variant))));
    assert.equal(graded.score, 1, `right answer: ${JSON.stringify(graded)}`);
    assert.equal((await grade(variant, wrong(variant))).score, wrongScore, 'wrong answer');

    const review = await render(variant, { submission: graded, showAnswer: true });
    assert.equal(!review.submissionHtmls[0].trim(), emptySubmissionPanel, 'submission panel');
    console.log(`ok   ${qid} ${JSON.stringify(timings)} ms`);
  } catch (err: any) {
    failures++;
    console.log(`FAIL ${qid}: ${err.message}`);
  }
}

await finish();
console.log(`${cases.length - failures}/${cases.length} passed`);
process.exit(failures ? 1 : 0);
