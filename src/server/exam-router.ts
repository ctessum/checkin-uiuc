import { TRPCError } from '@trpc/server';
import { and, desc, eq, isNotNull, isNull } from 'drizzle-orm';
import { z } from 'zod';

import { examProblems, round } from '../shared/score.ts';
import { canvasCsv } from './canvas-csv.ts';
import type { Db } from './db.ts';
import { loadContent, loadSessions, maxScore } from './exam-store.ts';
import type { Renderer } from './renderer.ts';
import { enrollment, exam, examQuestion, examSession, examTopic, person, rubricItem } from './schema.ts';
import { audit, changeCourse, instructor, member, staff, t } from './trpc.ts';

const examId = z.object({ examId: z.number().int().positive() });
const line = (max: number) => z.string().trim().min(1).max(max);
const points = z.number().min(-1000).max(1000).transform(round);
const content = z.object({
  title: line(200),
  topics: z.array(z.object({
    name: line(200),
    draw: z.number().int().min(1).max(20),
    points: points.pipe(z.number().positive()),
    questions: z.array(z.object({
      title: line(300),
      qid: z.string().trim().regex(/^[\w-]+(\/[\w-]+)*$/, 'That is not a PrairieLearn question ID.').max(300).nullable(),
      prompt: z.string().trim().max(10_000),
      rubric: z.array(z.object({ description: line(1000), points })).max(50),
    })).max(100),
  })).max(30),
});

export async function findExam(db: Db, courseId: number, id: number) {
  const [row] = await db.select().from(exam).where(and(eq(exam.id, id), eq(exam.courseId, courseId)));
  if (!row) throw new TRPCError({ code: 'NOT_FOUND', message: 'Exam not found.' });
  return row;
}

const refuse = (message: string) => new TRPCError({ code: 'BAD_REQUEST', message });

/** Finds question IDs that PrairieLearn does not have, so a typo shows up before the exam rather than during it. */
async function unknownQuestions(renderer: Renderer | null, topics: Awaited<ReturnType<typeof loadContent>>) {
  const qids = topics.flatMap((topic) => topic.questions.flatMap((q) => q.qid ?? []));
  if (!qids.length) return [];
  if (!renderer) return ['The PrairieLearn question service is not set up, so only written prompts can be used.'];
  const known = new Set((await renderer.list()).map((q) => q.qid));
  return qids.filter((qid) => !known.has(qid)).map((qid) => `PrairieLearn has no question "${qid}".`);
}

export const examsRouter = t.router({
  list: staff.query(({ ctx, input }) =>
    ctx.db.select({ id: exam.id, title: exam.title, status: exam.status }).from(exam)
      .where(eq(exam.courseId, input.courseId)).orderBy(desc(exam.id))),

  create: instructor.input(z.object({ title: line(200) })).mutation(({ ctx, input }) =>
    changeCourse(ctx, input.courseId, async (tx) => {
      const [created] = await tx.insert(exam).values(input).returning({ id: exam.id });
      await audit(tx, input.courseId, ctx.person, 'exam.create', { exam: input.title });
      return { id: created!.id };
    })),

  get: staff.input(examId).query(async ({ ctx, input }) => {
    const row = await findExam(ctx.db, input.courseId, input.examId);
    const topics = await loadContent(ctx.db, row.id);
    return { id: row.id, title: row.title, status: row.status, version: row.version, topics, max: maxScore(topics), problems: examProblems({ title: row.title, topics }) };
  }),

  /** PrairieLearn questions to choose from, or null when the question service is not set up. */
  questionBank: instructor.query(({ ctx }) => ctx.renderer?.list() ?? null),

  /** Replaces the whole content of a draft. Unfinished drafts can be saved; opening is what checks them. */
  save: instructor.input(examId.extend({ version: z.number().int(), content })).mutation(({ ctx, input }) =>
    changeCourse(ctx, input.courseId, async (tx) => {
      const row = await findExam(tx, input.courseId, input.examId);
      if (row.status !== 'draft') throw refuse('Only a draft can be edited.');
      if (row.version !== input.version) {
        throw new TRPCError({ code: 'CONFLICT', message: 'Someone else edited this exam. Reload the page to see their version.' });
      }
      await tx.update(exam).set({ title: input.content.title, version: row.version + 1 }).where(eq(exam.id, row.id));
      await tx.delete(examTopic).where(eq(examTopic.examId, row.id));
      for (const [position, { questions, ...topic }] of input.content.topics.entries()) {
        const [savedTopic] = await tx.insert(examTopic).values({ examId: row.id, position, ...topic }).returning({ id: examTopic.id });
        for (const [qPosition, { rubric, ...question }] of questions.entries()) {
          const [savedQuestion] = await tx.insert(examQuestion)
            .values({ topicId: savedTopic!.id, position: qPosition, ...question }).returning({ id: examQuestion.id });
          if (rubric.length) {
            await tx.insert(rubricItem).values(rubric.map((r, rPosition) => ({ questionId: savedQuestion!.id, position: rPosition, ...r })));
          }
        }
      }
      await audit(tx, input.courseId, ctx.person, 'exam.edit', { exam: input.content.title });
      return { version: row.version + 1 };
    })),

  setStatus: instructor.input(examId.extend({ status: z.enum(['draft', 'open', 'released']) })).mutation(async ({ ctx, input }) => {
    // Ask PrairieLearn before locking anything, because it can be slow.
    const before = await findExam(ctx.db, input.courseId, input.examId);
    const opening = before.status === 'draft' && input.status === 'open';
    const unknown = opening ? await unknownQuestions(ctx.renderer, await loadContent(ctx.db, before.id)) : [];
    return changeCourse(ctx, input.courseId, async (tx) => {
      const row = await findExam(tx, input.courseId, input.examId);
      if (row.version !== before.version || row.status !== before.status) {
        throw new TRPCError({ code: 'CONFLICT', message: 'The exam just changed. Please try again.' });
      }
      const step = `${row.status} to ${input.status}`;
      if (step === 'draft to open') {
        const problems = [...examProblems({ title: row.title, topics: await loadContent(tx, row.id) }), ...unknown];
        if (problems.length) throw refuse(problems.join(' '));
      } else if (step === 'open to draft') {
        const [any] = await tx.select({ id: examSession.id }).from(examSession).where(eq(examSession.examId, row.id)).limit(1);
        if (any) throw refuse('Students have already been examined, so the questions cannot change.');
      } else if (step === 'open to released') {
        const sessions = await loadSessions(tx, row.id);
        const unfinished = sessions.filter((s) => !s.finishedAt);
        if (!sessions.length) throw refuse('No one has taken this exam yet.');
        if (unfinished.length) throw refuse(`Finish or void these first: ${unfinished.map((s) => s.name ?? s.upn).join(', ')}.`);
      } else if (step !== 'released to open') {
        throw refuse(`An exam cannot go from ${step}.`);
      }
      await tx.update(exam).set({ status: input.status }).where(eq(exam.id, row.id));
      await audit(tx, input.courseId, ctx.person, 'exam.status', { exam: row.title, from: row.status, to: input.status });
    });
  }),

  /** Everyone examined so far. TAs see who is done, but scores only for students they examined. */
  sessions: staff.input(examId).query(async ({ ctx, input }) => {
    await findExam(ctx.db, input.courseId, input.examId);
    const sessions = await loadSessions(ctx.db, input.examId);
    return sessions.map((s) => {
      const canOpen = ctx.role === 'instructor' || s.examinerId === ctx.person.id;
      return { ...s, canOpen, score: canOpen ? s.score : null };
    });
  }),

  /** A file for Canvas's gradebook import. Changes nothing, but is a mutation so that it is recorded. */
  exportCsv: instructor.input(examId).mutation(async ({ ctx, input }) => {
    const row = await findExam(ctx.db, input.courseId, input.examId);
    if (row.status !== 'released') throw refuse('Release the scores before exporting them.');
    const sessions = await loadSessions(ctx.db, row.id);
    const max = maxScore(await loadContent(ctx.db, row.id));
    await audit(ctx.db, input.courseId, ctx.person, 'exam.export', { exam: row.title, students: sessions.length });
    return { filename: `${row.title.replace(/[^\w-]+/g, '_')}.csv`, csv: canvasCsv(row.title, max, sessions) };
  }),

  /** A student's own released scores. */
  myScores: member.query(async ({ ctx, input }) => {
    const taken = await ctx.db.select({ examId: exam.id, title: exam.title, sessionId: examSession.id })
      .from(examSession)
      .innerJoin(exam, eq(exam.id, examSession.examId))
      .innerJoin(enrollment, eq(enrollment.id, examSession.enrollmentId))
      .innerJoin(person, eq(person.id, enrollment.personId))
      .where(and(
        eq(exam.courseId, input.courseId), eq(exam.status, 'released'), eq(person.id, ctx.person.id),
        isNull(examSession.voidedAt), isNotNull(examSession.finishedAt),
      ))
      .orderBy(desc(exam.id));
    return Promise.all(taken.map(async ({ examId, title, sessionId }) => {
      const mine = (await loadSessions(ctx.db, examId)).find((s) => s.id === sessionId)!;
      return { examId, title, score: mine.score, max: mine.max };
    }));
  }),
});
