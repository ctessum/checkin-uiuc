import { and, asc, eq, inArray, isNull } from 'drizzle-orm';

import { questionScore, round } from '../shared/score.ts';
import type { Db } from './db.ts';
import { enrollment, examQuestion, examSession, examTopic, person, rubricItem, sessionQuestion } from './schema.ts';

/** An exam's topics, questions and rubrics, in order. */
export async function loadContent(db: Db, examId: number) {
  const topics = await db.select().from(examTopic).where(eq(examTopic.examId, examId)).orderBy(asc(examTopic.position));
  const questions = topics.length
    ? await db.select().from(examQuestion).where(inArray(examQuestion.topicId, topics.map((t) => t.id))).orderBy(asc(examQuestion.position))
    : [];
  const rubric = questions.length
    ? await db.select().from(rubricItem).where(inArray(rubricItem.questionId, questions.map((q) => q.id))).orderBy(asc(rubricItem.position))
    : [];
  return topics.map(({ id, name, draw, points }) => ({
    id, name, draw, points,
    questions: questions.filter((q) => q.topicId === id).map((q) => ({
      id: q.id, title: q.title, qid: q.qid, prompt: q.prompt,
      rubric: rubric.filter((r) => r.questionId === q.id).map((r) => ({ id: r.id, description: r.description, points: r.points })),
    })),
  }));
}

export const maxScore = (topics: { draw: number; points: number }[]) => round(topics.reduce((sum, t) => sum + t.draw * t.points, 0));

/** Sessions that count (not voided) with their scores. `score` is null until every question is scored. */
export async function loadSessions(db: Db, examId: number) {
  const topics = await loadContent(db, examId);
  const known = new Map(topics.flatMap((t) => t.questions.map((q) => [q.id, { max: t.points, rubric: q.rubric }] as const)));
  const sessions = await db
    .select({
      id: examSession.id, enrollmentId: enrollment.id, name: enrollment.name, loginName: person.name, upn: person.upn,
      examinerId: examSession.examinerId, method: examSession.method, startedAt: examSession.startedAt, finishedAt: examSession.finishedAt,
    })
    .from(examSession)
    .innerJoin(enrollment, eq(enrollment.id, examSession.enrollmentId))
    .innerJoin(person, eq(person.id, enrollment.personId))
    .where(and(eq(examSession.examId, examId), isNull(examSession.voidedAt)))
    .orderBy(asc(examSession.id));
  const drawn = await db
    .select({ sessionId: sessionQuestion.sessionId, questionId: sessionQuestion.questionId, ticked: sessionQuestion.ticked, adjustment: sessionQuestion.adjustment })
    .from(sessionQuestion).innerJoin(examSession, eq(examSession.id, sessionQuestion.sessionId))
    .where(and(eq(examSession.examId, examId), isNull(examSession.voidedAt), isNull(sessionQuestion.replacedAt)));
  const max = maxScore(topics);
  return sessions.map(({ name, loginName, ...s }) => {
    const scores = drawn.filter((d) => d.sessionId === s.id).map((d) => {
      const q = known.get(d.questionId)!;
      return questionScore(q.max, q.rubric, d.ticked, d.adjustment);
    });
    const score = scores.includes(null) ? null : round(scores.reduce<number>((sum, n) => sum + n!, 0));
    return { ...s, name: name ?? loginName, score, max };
  });
}
