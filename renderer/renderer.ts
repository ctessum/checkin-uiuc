/**
 * Runs PrairieLearn's unmodified freeform question code without its database.
 * PL_DIR must point at a built PrairieLearn checkout, COURSE_DIR at a course repository.
 */
import { execFileSync } from 'node:child_process';
import { glob, readFile } from 'node:fs/promises';
import * as path from 'node:path';
import { pathToFileURL } from 'node:url';

function requireEnv(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`${name} must be set`);
  return path.resolve(value);
}

export const PL_DIR = requireEnv('PL_DIR');
export const COURSE_DIR = requireEnv('COURSE_DIR');

/** Set PL_BUILD=dist to run PrairieLearn's compiled code, as production would. */
const compiled = process.env.PL_BUILD === 'dist';

/** Imports one of PrairieLearn's own modules, given without its extension. */
export function pl(module: string): Promise<any> {
  const file = compiled ? `dist/${module}.js` : `src/${module}.ts`;
  return import(pathToFileURL(path.join(PL_DIR, 'apps/prairielearn', file)).href);
}

const { config } = await pl('lib/config');
config.devMode = false;
config.workersExecutionMode = 'native';
// PrairieLearn reports worker load to its database, which we do not have. This is the longest wait
// a timer allows (24 days), so each report fails once instead of every 10 seconds.
config.reportIntervalSec = 2_147_483;
config.workersCount = Number(process.env.WORKERS ?? 1);

const freeform = await pl('question-servers/freeform');
const codeCaller = await pl('lib/code-caller/index');
const assets = await pl('lib/assets');

const course = {
  id: '1',
  path: COURSE_DIR,
  commit_hash: execFileSync('git', ['rev-parse', 'HEAD'], { cwd: COURSE_DIR }).toString().trim(),
  // Keeps student identity out of question code, and avoids a database lookup.
  questions_receive_user_data: false,
};
const caller = { userId: null, groupId: null, variantCourse: { id: course.id } };

/** The whole state of a question instance. Plain JSON, so the app can store it. */
export interface VariantState {
  qid: string;
  variant_seed: string;
  params: Record<string, unknown>;
  true_answer: Record<string, unknown>;
  options: Record<string, unknown>;
}

export interface SubmissionState {
  submitted_answer: Record<string, unknown>;
  raw_submitted_answer: Record<string, unknown>;
  format_errors: Record<string, unknown>;
  partial_scores: Record<string, unknown>;
  feedback: Record<string, unknown>;
  params: Record<string, unknown>;
  true_answer: Record<string, unknown>;
  gradable: boolean;
  score: number | null;
}

export async function init() {
  await Promise.all([assets.init(), freeform.init(), codeCaller.init()]);
}

export async function finish() {
  await codeCaller.finish();
  await assets.close();
}

async function loadQuestion(qid: string) {
  if (!/^[\w-]+(\/[\w-]+)*$/.test(qid)) throw new Error(`Invalid question ID: ${qid}`);
  const info = JSON.parse(
    await readFile(path.join(COURSE_DIR, 'questions', qid, 'info.json'), 'utf8'),
  );
  if (info.type !== 'v3') throw new Error(`Unsupported question type: ${info.type}`);
  return {
    id: qid,
    qid,
    directory: qid,
    course_id: course.id,
    type: 'Freeform',
    options: info.options ?? {},
    partial_credit: info.partialCredit ?? true,
    dependencies: info.dependencies ?? {},
    share_publicly: false,
    share_source_publicly: false,
  };
}

/** Every question this service can show. Workspace questions are left out. */
export async function listQuestions(): Promise<{ qid: string; title: string; topic: string }[]> {
  const root = path.join(COURSE_DIR, 'questions');
  const found = [];
  for await (const file of glob('**/info.json', { cwd: root })) {
    const qid = path.dirname(file).split(path.sep).join('/');
    try {
      const info = JSON.parse(await readFile(path.join(root, file), 'utf8'));
      if (info.type !== 'v3' || info.workspaceOptions) continue;
      found.push({ qid, title: String(info.title ?? qid), topic: String(info.topic ?? '') });
    } catch (err) {
      console.error(`Skipping ${qid}: ${(err as Error).message}`);
    }
  }
  return found.sort((a, b) => a.qid.localeCompare(b.qid));
}

function unwrap<T>({ courseIssues, data }: { courseIssues: any[]; data: T }): T {
  const fatal = courseIssues.filter((issue) => issue.fatal);
  for (const issue of fatal) {
    const output = issue.data?.outputBoth;
    if (output) console.error(`Question code output:\n${output}`);
  }
  if (fatal.length > 0) throw new Error(fatal.map((issue) => issue.message).join('\n'));
  return data;
}

function toVariant(state: VariantState) {
  return {
    id: '1',
    question_id: state.qid,
    course_id: course.id,
    variant_seed: state.variant_seed,
    params: state.params,
    true_answer: state.true_answer,
    options: state.options,
    preferences: {},
    broken: false,
    broken_at: null,
    num_tries: 0,
    modified_at: new Date(0),
  };
}

export async function makeVariant(qid: string, variant_seed: string): Promise<VariantState> {
  // Same form as PrairieLearn's own seeds. Larger numbers crash question code that uses NumPy.
  if (!/^[0-9a-z]{1,7}$/.test(variant_seed) || Number.parseInt(variant_seed, 36) >= 2 ** 32) {
    throw new Error('The seed must be a base-36 number below 2^32.');
  }
  const question = await loadQuestion(qid);
  const generated: any = unwrap(
    await freeform.generate(question, course, variant_seed, {}, caller),
  );
  const variant = {
    variant_seed,
    params: generated.params ?? {},
    true_answer: generated.true_answer ?? {},
    options: {},
    preferences: {},
    broken: false,
  };
  const prepared: any = unwrap(await freeform.prepare(question, course, variant, caller));
  return {
    qid,
    variant_seed,
    params: prepared.params,
    true_answer: prepared.true_answer,
    options: {},
  };
}

export async function render(
  state: VariantState,
  { submission = null, showAnswer = false }: {
    submission?: SubmissionState | null;
    showAnswer?: boolean;
  } = {},
): Promise<{
  extraHeadersHtml: string;
  questionHtml: string;
  submissionHtmls: string[];
  answerHtml: string;
}> {
  const question = await loadQuestion(state.qid);
  const fullSubmission = submission && {
    id: '1',
    broken: false,
    modified_at: new Date(0),
    ...submission,
  };
  return unwrap(
    await freeform.render({
      renderSelection: { question: true, submissions: submission != null, answer: showAnswer },
      variant: toVariant(state),
      question,
      submission: fullSubmission,
      submissions: fullSubmission ? [fullSubmission] : [],
      course,
      locals: {
        urlPrefix: '/course',
        questionUrl: `/question/${state.qid}/`,
        baseUrl: '/course',
        clientFilesQuestionUrl: `/files/question/${state.qid}`,
        clientFilesCourseUrl: '/files/course',
        clientFilesQuestionGeneratedFileUrl: `/files/generated/${state.qid}`,
        externalImageCaptureUrl: null,
        workspaceUrl: null,
        showCorrectAnswer: showAnswer,
        allowAnswerEditing: true,
      },
      caller,
    }),
  );
}

export async function grade(
  state: VariantState,
  submitted_answer: Record<string, unknown>,
): Promise<SubmissionState> {
  const question = await loadQuestion(state.qid);
  const variant = toVariant(state);
  const parsed: any = unwrap(
    await freeform.parse(
      { submitted_answer, raw_submitted_answer: submitted_answer, gradable: true },
      variant,
      question,
      course,
      caller,
    ),
  );
  // PrairieLearn does not grade answers it could not parse.
  if (!parsed.gradable) return { ...parsed, partial_scores: {}, score: null };
  return unwrap(
    await freeform.grade({ ...parsed, broken: false }, variant, question, course, caller),
  );
}

export { assets };
