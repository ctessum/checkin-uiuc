import { createHash, randomBytes, randomInt } from 'node:crypto';

import { TRPCError } from '@trpc/server';
import { and, asc, eq, gt, isNull, lt } from 'drizzle-orm';
import { z } from 'zod';

import { questionScore, round } from '../shared/score.ts';
import type { Db } from './db.ts';
import { findExam } from './exam-router.ts';
import { loadContent } from './exam-store.ts';
import type { Renderer, Variant } from './renderer.ts';
import { lockCourse } from './roster.ts';
import { checkInMethod, checkInToken, enrollment, exam, examQuestion, examSession, person, sessionQuestion } from './schema.ts';
import type { Person } from './session.ts';
import { activeRole, audit, loggedIn, member, staff, t } from './trpc.ts';

const hash = (token: string) => createHash('sha256').update(token).digest('hex');
const TOKEN_SECONDS = 30;
const id = z.number().int().positive();

const refuse = (message: string) => new TRPCError({ code: 'BAD_REQUEST', message });
const notFound = () => new TRPCError({ code: 'NOT_FOUND', message: 'Exam session not found.' });

const student = { enrollmentId: enrollment.id, name: enrollment.name, loginName: person.name, upn: person.upn };

async function findStudent(db: Db, courseId: number, match: ReturnType<typeof eq>) {
  const [row] = await db.select(student).from(enrollment).innerJoin(person, eq(person.id, enrollment.personId))
    .where(and(match, eq(enrollment.courseId, courseId), eq(enrollment.role, 'student'), eq(enrollment.active, true)));
  return row && { enrollmentId: row.enrollmentId, name: row.name ?? row.loginName, upn: row.upn };
}

export const checkInRouter = t.router({
  /** The code in a student's QR code. The page asks for a new one before the old one runs out. */
  token: member.mutation(async ({ ctx, input }) => {
    if (ctx.role !== 'student') throw new TRPCError({ code: 'FORBIDDEN', message: 'Only students check in.' });
    const [mine] = await ctx.db.select({ id: enrollment.id }).from(enrollment)
      .where(and(eq(enrollment.courseId, input.courseId), eq(enrollment.personId, ctx.person.id)));
    const token = randomBytes(18).toString('base64url');
    await ctx.db.delete(checkInToken).where(and(eq(checkInToken.enrollmentId, mine!.id), lt(checkInToken.expiresAt, new Date())));
    await ctx.db.insert(checkInToken).values({ tokenHash: hash(token), enrollmentId: mine!.id, expiresAt: new Date(Date.now() + TOKEN_SECONDS * 1000) });
    return { token, seconds: TOKEN_SECONDS };
  }),

  scan: staff.input(z.object({ token: z.string().max(100) })).mutation(async ({ ctx, input }) => {
    const [used] = await ctx.db.delete(checkInToken)
      .where(and(eq(checkInToken.tokenHash, hash(input.token)), gt(checkInToken.expiresAt, new Date())))
      .returning({ enrollmentId: checkInToken.enrollmentId });
    const found = used && (await findStudent(ctx.db, input.courseId, eq(enrollment.id, used.enrollmentId)));
    if (!found) throw refuse('This code has expired, was already used, or is for another course. Scan the new code on the student\'s screen.');
    return found;
  }),

  /** For the number printed on an i-card. TAs can look up a UIN they were shown, but never see a list of them. */
  uin: staff.input(z.object({ uin: z.string().trim().regex(/^\d{9}$/, 'A UIN has 9 digits.') })).mutation(async ({ ctx, input }) => {
    const found = await findStudent(ctx.db, input.courseId, eq(enrollment.uin, input.uin));
    if (!found) throw refuse('No student in this course has that UIN.');
    return found;
  }),
});

/** Picks `count` items at random, without repeats. */
function sample<T>(items: T[], count: number): T[] {
  const pool = [...items];
  return Array.from({ length: count }, () => pool.splice(randomInt(pool.length), 1)[0]!);
}

/** PrairieLearn's own seed format: a number below 2^32, in base 36. Larger ones crash question code. */
export const newSeed = () => randomInt(2 ** 32).toString(36);

/** Finds a session this person may work on: their own, or any in a course they teach. */
async function findSession(db: Db, who: Person, sessionId: number) {
  const [row] = await db.select({ session: examSession, exam }).from(examSession)
    .innerJoin(exam, eq(exam.id, examSession.examId)).where(eq(examSession.id, sessionId));
  const role = row && (await activeRole(db, row.exam.courseId, who.id));
  if (!row || !(role === 'instructor' || (role === 'ta' && row.session.examinerId === who.id))) throw notFound();
  return { ...row, role };
}

/** Runs a change to one session, holding it still, after checking that it can still be changed. */
function changeSession<T>(
  ctx: { db: Db; person: Person }, sessionId: number,
  change: (tx: Db, found: Awaited<ReturnType<typeof findSession>>) => Promise<T>,
): Promise<T> {
  return ctx.db.transaction(async (tx) => {
    const { exam: { id: examId } } = await findSession(tx, ctx.person, sessionId);
    // Holding the exam stops scores from being released halfway through this change.
    await tx.select({ id: exam.id }).from(exam).where(eq(exam.id, examId)).for('share');
    await tx.select({ id: examSession.id }).from(examSession).where(eq(examSession.id, sessionId)).for('update');
    const found = await findSession(tx, ctx.person, sessionId);
    if (found.session.voidedAt) throw refuse('This session was voided.');
    if (found.exam.status === 'released' && found.role !== 'instructor') throw refuse('Scores have been released. Ask an instructor to change them.');
    return change(tx, found);
  });
}

const drawnQuestions = (db: Db, sessionId: number) =>
  db.select().from(sessionQuestion).where(eq(sessionQuestion.sessionId, sessionId)).orderBy(asc(sessionQuestion.position), asc(sessionQuestion.id));

async function studentLabel(db: Db, enrollmentId: number) {
  const [row] = await db.select(student).from(enrollment).innerJoin(person, eq(person.id, enrollment.personId)).where(eq(enrollment.id, enrollmentId));
  return { name: row!.name ?? row!.loginName, upn: row!.upn };
}

const questionInput = z.object({ sessionId: id, sessionQuestionId: id });

export const sessionsRouter = t.router({
  /** Begins an exam for a student whose identity the examiner has confirmed, and draws the questions. */
  start: staff.input(z.object({ examId: id, enrollmentId: id, method: z.enum(checkInMethod.enumValues) })).mutation(({ ctx, input }) =>
    ctx.db.transaction(async (tx) => {
      await lockCourse(tx, input.courseId);
      const row = await findExam(tx, input.courseId, input.examId);
      if (row.status !== 'open') throw refuse('This exam is not open.');
      const who = await findStudent(tx, input.courseId, eq(enrollment.id, input.enrollmentId));
      if (!who) throw refuse('That person is not a student in this course.');
      const [existing] = await tx.select({ id: examSession.id, examinerId: examSession.examinerId, upn: person.upn }).from(examSession)
        .innerJoin(person, eq(person.id, examSession.examinerId))
        .where(and(eq(examSession.examId, row.id), eq(examSession.enrollmentId, who.enrollmentId), isNull(examSession.voidedAt)));
      // Starting twice, for example after a lost connection, goes back to the same session.
      if (existing?.examinerId === ctx.person.id) return { id: existing.id };
      if (existing) throw new TRPCError({ code: 'CONFLICT', message: `${existing.upn} already started this student's exam.` });

      const [session] = await tx.insert(examSession)
        .values({ examId: row.id, enrollmentId: who.enrollmentId, examinerId: ctx.person.id, method: input.method }).returning({ id: examSession.id });
      const drawn = (await loadContent(tx, row.id)).flatMap((topic) => sample(topic.questions, topic.draw));
      await tx.insert(sessionQuestion).values(drawn.map((q, position) => ({ sessionId: session!.id, questionId: q.id, position, seed: newSeed() })));
      await audit(tx, input.courseId, ctx.person, 'session.start', { exam: row.title, student: who.upn, method: input.method });
      return { id: session!.id };
    })),

  get: loggedIn.input(z.object({ sessionId: id })).query(async ({ ctx, input }) => {
    const { session, exam: { id: examId, courseId, title, status }, role } = await findSession(ctx.db, ctx.person, input.sessionId);
    const topics = await loadContent(ctx.db, examId);
    const drawn = await drawnQuestions(ctx.db, session.id);
    return {
      id: session.id, examId, courseId, title, student: await studentLabel(ctx.db, session.enrollmentId),
      finishedAt: session.finishedAt, voided: session.voidedAt !== null, canVoid: role === 'instructor',
      canScore: session.voidedAt === null && (status !== 'released' || role === 'instructor'),
      questions: drawn.filter((d) => !d.replacedAt).map((d) => {
        const topic = topics.find((tp) => tp.questions.some((q) => q.id === d.questionId))!;
        const { title: questionTitle, qid, prompt, rubric } = topic.questions.find((q) => q.id === d.questionId)!;
        return {
          id: d.id, topic: topic.name, max: topic.points, title: questionTitle, qid, prompt, rubric,
          ticked: d.ticked, adjustment: d.adjustment, notes: d.notes, revision: d.revision,
          canSwap: topic.questions.some((q) => !drawn.some((other) => other.questionId === q.id)),
        };
      }),
    };
  }),

  /** Saves the whole score for one question, so repeating it after a lost connection is harmless. */
  score: loggedIn.input(questionInput.extend({
    revision: z.number().int(),
    ticked: z.array(id).max(50).nullable(),
    adjustment: z.number().min(-1000).max(1000).transform(round),
    notes: z.string().max(10_000),
  })).mutation(({ ctx, input }) => changeSession(ctx, input.sessionId, async (tx, found) => {
    const old = (await drawnQuestions(tx, input.sessionId)).find((q) => q.id === input.sessionQuestionId);
    if (!old || old.replacedAt) throw refuse('This question is no longer part of the exam.');
    const topic = (await loadContent(tx, found.exam.id)).find((tp) => tp.questions.some((q) => q.id === old.questionId))!;
    const { rubric, title } = topic.questions.find((q) => q.id === old.questionId)!;
    const ticked = input.ticked && [...new Set(input.ticked)].sort((a, b) => a - b);
    if (ticked?.some((item) => !rubric.some((r) => r.id === item))) throw refuse('That rubric item belongs to another question.');
    if (found.session.finishedAt && !ticked) throw refuse('A finished exam needs a score for every question.');

    const next = { ticked, adjustment: input.adjustment, notes: input.notes };
    const same = JSON.stringify(next) === JSON.stringify({ ticked: old.ticked, adjustment: old.adjustment, notes: old.notes });
    if (same) return { revision: old.revision };
    if (old.revision !== input.revision) {
      throw new TRPCError({ code: 'CONFLICT', message: 'This score was changed somewhere else. Reload to see it.' });
    }
    const revision = old.revision + 1;
    await tx.update(sessionQuestion).set({ ...next, revision }).where(eq(sessionQuestion.id, old.id));
    if (found.session.finishedAt) {
      const [from, to] = [old, next].map((s) => questionScore(topic.points, rubric, s.ticked, s.adjustment));
      if (from !== to) {
        const { upn } = await studentLabel(tx, found.session.enrollmentId);
        await audit(tx, found.exam.courseId, ctx.person, 'session.change_score', { exam: found.exam.title, student: upn, question: title, from, to });
      }
    }
    return { revision };
  })),

  /** Swaps a question for another from the same topic. The old one stays on record. */
  redraw: loggedIn.input(questionInput.extend({ reason: z.string().trim().min(1, 'Give a reason.').max(500) }))
    .mutation(({ ctx, input }) => changeSession(ctx, input.sessionId, async (tx, found) => {
      if (found.session.finishedAt) throw refuse('This exam is finished.');
      const drawn = await drawnQuestions(tx, input.sessionId);
      const old = drawn.find((q) => q.id === input.sessionQuestionId);
      if (!old || old.replacedAt) throw refuse('This question is no longer part of the exam.');
      const topic = (await loadContent(tx, found.exam.id)).find((tp) => tp.questions.some((q) => q.id === old.questionId))!;
      const unused = topic.questions.filter((q) => !drawn.some((d) => d.questionId === q.id));
      if (!unused.length) throw refuse('This topic has no other questions left.');
      const [next] = sample(unused, 1);
      await tx.update(sessionQuestion).set({ replacedAt: new Date(), replaceReason: input.reason }).where(eq(sessionQuestion.id, old.id));
      await tx.insert(sessionQuestion).values({ sessionId: input.sessionId, questionId: next!.id, position: old.position, seed: newSeed() });
      const { upn } = await studentLabel(tx, found.session.enrollmentId);
      await audit(tx, found.exam.courseId, ctx.person, 'session.redraw', {
        exam: found.exam.title, student: upn, from: topic.questions.find((q) => q.id === old.questionId)!.title, to: next!.title, reason: input.reason,
      });
    })),

  finish: loggedIn.input(z.object({ sessionId: id })).mutation(({ ctx, input }) => changeSession(ctx, input.sessionId, async (tx, found) => {
    if (found.session.finishedAt) return;
    const drawn = await drawnQuestions(tx, input.sessionId);
    if (drawn.some((q) => !q.replacedAt && !q.ticked)) throw refuse('Score every question first.');
    await tx.update(examSession).set({ finishedAt: new Date() }).where(eq(examSession.id, input.sessionId));
    const { upn } = await studentLabel(tx, found.session.enrollmentId);
    await audit(tx, found.exam.courseId, ctx.person, 'session.finish', { exam: found.exam.title, student: upn });
  })),

  /** Sets a session aside so that the student can start again. Nothing is deleted. */
  void: loggedIn.input(z.object({ sessionId: id, reason: z.string().trim().min(1, 'Give a reason.').max(500) }))
    .mutation(({ ctx, input }) => changeSession(ctx, input.sessionId, async (tx, found) => {
      if (found.role !== 'instructor') throw new TRPCError({ code: 'FORBIDDEN', message: 'Only an instructor can void an exam.' });
      await tx.update(examSession).set({ voidedAt: new Date() }).where(eq(examSession.id, input.sessionId));
      const { upn } = await studentLabel(tx, found.session.enrollmentId);
      await audit(tx, found.exam.courseId, ctx.person, 'session.void', { exam: found.exam.title, student: upn, reason: input.reason });
    })),

  /** The correct answer PrairieLearn stored for this student's version of a question. */
  answer: loggedIn.input(questionInput).query(async ({ ctx, input }) =>
    (await loadVariant(ctx.db, ctx.renderer, ctx.person, input.sessionId, input.sessionQuestionId)).true_answer ?? null),
});

/** Gets a drawn question's variant, creating and saving it the first time. */
export async function loadVariant(db: Db, renderer: Renderer | null, who: Person, sessionId: number, sessionQuestionId: number): Promise<Variant> {
  await findSession(db, who, sessionId);
  const mine = and(eq(sessionQuestion.id, sessionQuestionId), eq(sessionQuestion.sessionId, sessionId));
  const read = async () => (await db.select({ variant: sessionQuestion.variant, seed: sessionQuestion.seed, qid: examQuestion.qid })
    .from(sessionQuestion).innerJoin(examQuestion, eq(examQuestion.id, sessionQuestion.questionId)).where(mine))[0];
  const row = await read();
  if (!row?.qid) throw notFound();
  if (row.variant) return row.variant;
  if (!renderer) throw refuse('The PrairieLearn question service is not set up.');
  const variant = await renderer.makeVariant(row.qid, row.seed);
  // If two requests got here together, both use whichever was saved first.
  await db.update(sessionQuestion).set({ variant }).where(and(mine, isNull(sessionQuestion.variant)));
  return (await read())!.variant!;
}
