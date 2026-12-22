import { eq } from 'drizzle-orm';
import { expect, test } from 'vitest';

import type { ExamContent } from '../shared/score.ts';
import { checkInToken, sessionQuestion } from './schema.ts';
import { as, code, connection, courseId, fakeRenderer, login, request } from './testing.ts';

const question = (title: string, qid: string | null = null) => ({
  title, qid, prompt: qid ? '' : `Explain ${title}.`,
  rubric: [{ description: 'Main idea', points: 3 }, { description: 'Detail', points: 2 }, { description: 'Serious error', points: -1 }],
});
const content: ExamContent = {
  title: 'Midterm, oral',
  topics: [
    { name: 'Written', draw: 1, points: 5, questions: [question('A1'), question('A2')] },
    { name: 'Rendered', draw: 1, points: 5, questions: [question('B1', 'topic/b1')] },
  ],
};
type Api = Awaited<ReturnType<typeof as>>;

async function openExam(api: Api, body = content) {
  const { id: examId } = await api.exams.create.mutate({ courseId, title: 'x' });
  await api.exams.save.mutate({ courseId, examId, version: 1, content: body });
  await api.exams.setStatus.mutate({ courseId, examId, status: 'open' });
  return examId;
}

async function start(api: Api, examId: number, who = 'dev-student1') {
  const student = (await api.roster.list.query({ courseId })).find((p) => p.upn.startsWith(who))!;
  const { id } = await api.sessions.start.mutate({ courseId, examId, enrollmentId: student.id, method: 'name' });
  return api.sessions.get.query({ sessionId: id });
}

type Session = Awaited<ReturnType<typeof start>>;
const score = (api: Api, s: Session, index: number, ticks: number[] | null, more = {}) => {
  const q = s.questions[index]!;
  return api.sessions.score.mutate({
    sessionId: s.id, sessionQuestionId: q.id, revision: q.revision,
    ticked: ticks && ticks.map((i) => q.rubric[i]!.id), adjustment: 0, notes: '', ...more,
  });
};

test('an exam runs from setup to released scores', async () => {
  const [instructor, ta, student] = [await as('dev-instructor'), await as('dev-ta'), await as('dev-student1')];
  const examId = await openExam(instructor);
  const { token } = await student.checkIn.token.mutate({ courseId });
  const found = await ta.checkIn.scan.mutate({ courseId, token });
  expect(found).toMatchObject({ name: 'Dev Student One' });
  const { id } = await ta.sessions.start.mutate({ courseId, examId, enrollmentId: found.enrollmentId, method: 'qr' });
  const s = await ta.sessions.get.query({ sessionId: id });
  expect(s.questions.map((q) => q.topic)).toEqual(['Written', 'Rendered']);

  await expect(ta.sessions.finish.mutate({ sessionId: id })).rejects.toMatchObject(code('BAD_REQUEST'));
  await score(ta, s, 0, [0, 1]);
  await score(ta, s, 1, [0, 2], { adjustment: 0.5, notes: 'private note' });
  await expect(instructor.exams.setStatus.mutate({ courseId, examId, status: 'released' })).rejects.toMatchObject(code('BAD_REQUEST'));
  await ta.sessions.finish.mutate({ sessionId: id });
  expect(await student.exams.myScores.query({ courseId })).toEqual([]);
  await expect(instructor.exams.exportCsv.mutate({ courseId, examId })).rejects.toMatchObject(code('BAD_REQUEST'));

  await instructor.exams.setStatus.mutate({ courseId, examId, status: 'released' });
  expect(await student.exams.myScores.query({ courseId })).toEqual([{ examId, title: 'Midterm, oral', score: 7.5, max: 10 }]);
  expect(await (await as('dev-student2')).exams.myScores.query({ courseId })).toEqual([]);
  expect(await instructor.exams.exportCsv.mutate({ courseId, examId })).toEqual({
    filename: 'Midterm_oral.csv',
    csv: 'Student,ID,SIS User ID,SIS Login ID,Section,"Midterm, oral"\r\n    Points Possible,,,,,10\r\nDev Student One,,,dev-student1,,7.5\r\n',
  });

  // After release only an instructor can change a score, and the change is recorded.
  const after = await ta.sessions.get.query({ sessionId: id });
  expect(after.canScore).toBe(false);
  await expect(score(ta, after, 0, [])).rejects.toMatchObject(code('BAD_REQUEST'));
  await score(instructor, after, 0, []);
  expect((await student.exams.myScores.query({ courseId }))[0]!.score).toBe(2.5);
  expect((await instructor.audit.list.query({ courseId }))[0]).toMatchObject({ action: 'session.change_score', detail: { from: 5, to: 0 } });
});

test('students cannot reach anything about an exam except their released scores', async () => {
  const instructor = await as('dev-instructor');
  const examId = await openExam(instructor);
  const s = await start(instructor, examId);
  const student = await as('dev-student1');
  const sessionQuestionId = s.questions[1]!.id;
  for (const attempt of [
    () => student.exams.list.query({ courseId }), () => student.exams.get.query({ courseId, examId }),
    () => student.exams.sessions.query({ courseId, examId }), () => student.exams.questionBank.query({ courseId }),
    () => student.checkIn.uin.mutate({ courseId, uin: '000000003' }), () => student.checkIn.scan.mutate({ courseId, token: 'x' }),
    () => student.sessions.start.mutate({ courseId, examId, enrollmentId: 3, method: 'name' }),
  ]) await expect(attempt()).rejects.toMatchObject(code('FORBIDDEN'));
  for (const attempt of [
    () => student.sessions.get.query({ sessionId: s.id }), () => student.sessions.answer.query({ sessionId: s.id, sessionQuestionId }),
    () => score(student, s, 0, [0]), () => student.sessions.finish.mutate({ sessionId: s.id }),
    () => student.sessions.void.mutate({ sessionId: s.id, reason: 'x' }), () => student.sessions.redraw.mutate({ sessionId: s.id, sessionQuestionId, reason: 'x' }),
  ]) await expect(attempt()).rejects.toMatchObject(code('NOT_FOUND'));
  const page = await request(`/api/sessions/${s.id}/questions/${sessionQuestionId}?answer=1`, await login('dev-student1'));
  expect(page.status).toBe(404);
});

test('TAs run their own sessions but cannot set up exams or open another examiner\'s', async () => {
  const [instructor, ta] = [await as('dev-instructor'), await as('dev-ta')];
  const examId = await openExam(instructor);
  for (const attempt of [
    () => ta.exams.create.mutate({ courseId, title: 'x' }), () => ta.exams.save.mutate({ courseId, examId, version: 2, content }),
    () => ta.exams.setStatus.mutate({ courseId, examId, status: 'draft' }), () => ta.exams.exportCsv.mutate({ courseId, examId }),
  ]) await expect(attempt()).rejects.toMatchObject(code('FORBIDDEN'));

  const theirs = await start(instructor, examId);
  await expect(ta.sessions.get.query({ sessionId: theirs.id })).rejects.toMatchObject(code('NOT_FOUND'));
  await expect(start(ta, examId)).rejects.toMatchObject(code('CONFLICT'));
  await score(instructor, theirs, 0, [0]);
  await score(instructor, theirs, 1, [0]);
  expect((await ta.exams.sessions.query({ courseId, examId }))[0]).toMatchObject({ canOpen: false, score: null });

  const own = await start(ta, examId, 'dev-student2');
  await expect(ta.sessions.void.mutate({ sessionId: own.id, reason: 'x' })).rejects.toMatchObject(code('FORBIDDEN'));
});

test('a check-in code works once, for one course, and for 30 seconds', async () => {
  const [ta, student, instructor] = [await as('dev-ta'), await as('dev-student1'), await as('dev-instructor')];
  await expect(ta.checkIn.token.mutate({ courseId })).rejects.toMatchObject(code('FORBIDDEN'));
  const fresh = async () => (await student.checkIn.token.mutate({ courseId })).token;

  const token = await fresh();
  await ta.checkIn.scan.mutate({ courseId, token });
  await expect(ta.checkIn.scan.mutate({ courseId, token })).rejects.toMatchObject(code('BAD_REQUEST'));

  const other = await instructor.courses.create.mutate({ name: 'Other', term: 'x' });
  await expect(instructor.checkIn.scan.mutate({ courseId: other.id, token: await fresh() })).rejects.toMatchObject(code('BAD_REQUEST'));

  const late = await fresh();
  await connection.db.update(checkInToken).set({ expiresAt: new Date(Date.now() - 1) });
  await expect(ta.checkIn.scan.mutate({ courseId, token: late })).rejects.toMatchObject(code('BAD_REQUEST'));
});

test('a UIN finds a student in this course only', async () => {
  const [ta, instructor] = [await as('dev-ta'), await as('dev-instructor')];
  expect(await ta.checkIn.uin.mutate({ courseId, uin: ' 000000003 ' })).toMatchObject({ name: 'Dev Student Two' });
  const other = await instructor.courses.create.mutate({ name: 'Other', term: 'x' });
  await expect(instructor.checkIn.uin.mutate({ courseId: other.id, uin: '000000003' })).rejects.toMatchObject(code('BAD_REQUEST'));
});

test('an exam opens only when it is complete, and is then fixed', async () => {
  const api = await as('dev-instructor');
  const { id: examId } = await api.exams.create.mutate({ courseId, title: 'x' });
  const open = () => api.exams.setStatus.mutate({ courseId, examId, status: 'open' });
  const save = async (body: ExamContent) => {
    const { version } = await api.exams.get.query({ courseId, examId });
    return api.exams.save.mutate({ courseId, examId, version, content: body });
  };
  await expect(open()).rejects.toThrow('Add at least one topic');
  await save({ ...content, topics: [{ ...content.topics[0]!, draw: 3, points: 6 }] });
  await expect(open()).rejects.toThrow(/draws 3 but has only 2.*less than its 6 points/);
  await save({ ...content, topics: [{ ...content.topics[1]!, questions: [question('Typo', 'topic/typo')] }] });
  await expect(open()).rejects.toThrow('PrairieLearn has no question "topic/typo"');
  await expect(api.exams.save.mutate({ courseId, examId, version: 1, content })).rejects.toMatchObject(code('CONFLICT'));

  await save(content);
  await open();
  await expect(save(content)).rejects.toMatchObject(code('BAD_REQUEST'));
  await api.exams.setStatus.mutate({ courseId, examId, status: 'draft' });
  await open();
  await start(api, examId);
  await expect(api.exams.setStatus.mutate({ courseId, examId, status: 'draft' })).rejects.toMatchObject(code('BAD_REQUEST'));
});

test('an exam is only reachable through its own course', async () => {
  const api = await as('dev-instructor');
  const examId = await openExam(api);
  const other = await api.courses.create.mutate({ name: 'Other', term: 'x' });
  await expect(api.exams.get.query({ courseId: other.id, examId })).rejects.toMatchObject(code('NOT_FOUND'));
  await expect(api.exams.sessions.query({ courseId: other.id, examId })).rejects.toMatchObject(code('NOT_FOUND'));
  await expect(api.exams.setStatus.mutate({ courseId: other.id, examId, status: 'draft' })).rejects.toMatchObject(code('NOT_FOUND'));
});

test('saving a score again is harmless, but an outdated copy cannot overwrite a newer one', async () => {
  const api = await as('dev-instructor');
  const s = await start(api, await openExam(api));
  expect(await score(api, s, 0, [0])).toEqual({ revision: 1 });
  expect(await score(api, s, 0, [0])).toEqual({ revision: 1 });
  await expect(score(api, s, 0, [1])).rejects.toMatchObject(code('CONFLICT'));
  const otherItem = s.questions[1]!.rubric[0]!.id;
  await expect(score(api, s, 0, [], { ticked: [otherItem], revision: 1 })).rejects.toMatchObject(code('BAD_REQUEST'));
});

test('swapping draws an unused question and keeps the old one on record', async () => {
  const api = await as('dev-instructor');
  const s = await start(api, await openExam(api));
  const first = s.questions[0]!;
  await api.sessions.redraw.mutate({ sessionId: s.id, sessionQuestionId: first.id, reason: 'Discussed in class' });
  const after = await api.sessions.get.query({ sessionId: s.id });
  expect(new Set([first.title, after.questions[0]!.title])).toEqual(new Set(['A1', 'A2']));
  expect(after.questions[0]!.canSwap).toBe(false);
  await expect(api.sessions.redraw.mutate({ sessionId: s.id, sessionQuestionId: after.questions[0]!.id, reason: 'x' })).rejects.toMatchObject(code('BAD_REQUEST'));
  await expect(score(api, s, 0, [0])).rejects.toMatchObject(code('BAD_REQUEST'));
  expect(await connection.db.select().from(sessionQuestion).where(eq(sessionQuestion.id, first.id))).toMatchObject([{ replaceReason: 'Discussed in class' }]);
});

test('starting twice returns the same session, and voiding allows a fresh start', async () => {
  const api = await as('dev-instructor');
  const examId = await openExam(api);
  const [a, b] = await Promise.all([start(api, examId), start(api, examId)]);
  expect(a.id).toBe(b.id);
  await api.sessions.void.mutate({ sessionId: a.id, reason: 'Fire alarm' });
  await expect(score(api, a, 0, [0])).rejects.toMatchObject(code('BAD_REQUEST'));
  expect((await start(api, examId)).id).not.toBe(a.id);
  expect(await api.exams.sessions.query({ courseId, examId })).toHaveLength(1);
});

test('question pages are sandboxed, and a student\'s version never changes', async () => {
  const api = await as('dev-instructor');
  const s = await start(api, await openExam(api));
  const cookie = await login('dev-instructor');
  const url = `/api/sessions/${s.id}/questions/${s.questions[1]!.id}`;
  const [one, two] = await Promise.all([request(url, cookie), request(url, cookie)]);
  const policy = one.headers.get('content-security-policy')!;
  expect(policy).toContain('sandbox allow-scripts;');
  expect(policy).not.toContain('allow-same-origin');
  expect(await one.text()).toBe(await two.text());
  expect(await (await request(`${url}?answer=1`, cookie)).text()).toContain('with answer');
  expect(await api.sessions.answer.query({ sessionId: s.id, sessionQuestionId: s.questions[1]!.id })).toEqual({ x: 42 });

  expect((await request(url, '')).status).toBe(401);
  // A question belongs to one session, and a written prompt has no page.
  const other = await start(api, s.examId, 'dev-student2');
  expect((await request(`/api/sessions/${other.id}/questions/${s.questions[1]!.id}`, cookie)).status).toBe(404);
  expect((await request(`/api/sessions/${s.id}/questions/${s.questions[0]!.id}`, cookie)).status).toBe(404);
  fakeRenderer.down = true;
  expect((await request(`/api/sessions/${other.id}/questions/${other.questions[1]!.id}`, cookie)).status).toBe(502);
});
