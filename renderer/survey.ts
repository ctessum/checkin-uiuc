/** Tries to generate and render every question in the course, and groups the results. */
import { glob, readFile } from 'node:fs/promises';
import * as path from 'node:path';

import { COURSE_DIR, finish, init, makeVariant, render } from './renderer.js';

await init();
const root = path.join(COURSE_DIR, 'questions');
const results = new Map<string, string[]>();
const infos = (await Array.fromAsync(glob('**/info.json', { cwd: root }))).sort();
await Promise.all(
  infos.map(async (infoPath) => {
    const qid = path.dirname(infoPath);
    const info = JSON.parse(await readFile(path.join(root, infoPath), 'utf8'));
    const kind = info.workspaceOptions
      ? 'workspace'
      : info.gradingMethod === 'External'
        ? 'external autograder'
        : info.gradingMethod === 'Manual'
          ? 'manual grading'
          : 'graded by PrairieLearn elements';
    let outcome: string;
    try {
      const html = await render(await makeVariant(qid, 'abc123'));
      outcome = html.questionHtml.trim() ? 'renders' : 'EMPTY';
    } catch (err: any) {
      outcome = `FAILS: ${err.message.split('\n')[0]}`;
    }
    const key = `${kind} | ${outcome}`;
    results.set(key, [...(results.get(key) ?? []), qid]);
  }),
);
for (const [key, qids] of [...results].sort()) {
  console.log(`${qids.length}\t${key}${key.endsWith('renders') ? '' : `\n\t\t${qids.join('\n\t\t')}`}`);
}
await finish();
process.exit(0);
