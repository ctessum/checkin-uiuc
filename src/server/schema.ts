import { isNull } from 'drizzle-orm';
import {
  bigint, boolean, index, integer, jsonb, numeric, pgEnum, pgTable, text, timestamp, unique, uniqueIndex,
} from 'drizzle-orm/pg-core';

const id = () => bigint({ mode: 'number' }).primaryKey().generatedAlwaysAsIdentity();
const points = () => numeric({ precision: 8, scale: 2, mode: 'number' });
const createdAt = () => timestamp({ withTimezone: true }).notNull().defaultNow();

export const roleEnum = pgEnum('role', ['instructor', 'ta', 'student']);
export type Role = (typeof roleEnum.enumValues)[number];

/** Someone who can log in. Rosters create these before the person's first login. */
export const person = pgTable('person', {
  id: id(),
  /** Campus login name, lowercase, such as netid@illinois.edu. */
  upn: text().notNull().unique(),
  /** Name from the campus login. Course-specific names are on `enrollment`. */
  name: text(),
  canCreateCourses: boolean().notNull().default(false),
  createdAt: createdAt(),
});

export const loginSession = pgTable('login_session', {
  /** SHA-256 of the cookie value, so a database leak does not expose usable sessions. */
  tokenHash: text().primaryKey(),
  personId: bigint({ mode: 'number' }).notNull().references(() => person.id, { onDelete: 'cascade' }),
  expiresAt: timestamp({ withTimezone: true }).notNull(),
});

export const course = pgTable('course', {
  id: id(),
  name: text().notNull(),
  term: text().notNull(),
  timezone: text().notNull().default('America/Chicago'),
  createdAt: createdAt(),
});

/**
 * A person's place in one course. Name and UIN live here rather than on `person`
 * so that one instructor's roster file cannot change another course's records.
 */
export const enrollment = pgTable(
  'enrollment',
  {
    id: id(),
    courseId: bigint({ mode: 'number' }).notNull().references(() => course.id),
    personId: bigint({ mode: 'number' }).notNull().references(() => person.id),
    role: roleEnum().notNull(),
    /** Removed people keep their row, so their scores and history survive. */
    active: boolean().notNull().default(true),
    name: text(),
    uin: text(),
    createdAt: createdAt(),
  },
  (t) => [unique().on(t.courseId, t.personId), unique().on(t.courseId, t.uin), index().on(t.personId)],
);

/** Append-only record of who changed what. */
export const auditEvent = pgTable(
  'audit_event',
  {
    id: id(),
    courseId: bigint({ mode: 'number' }).notNull().references(() => course.id),
    actorId: bigint({ mode: 'number' }).notNull().references(() => person.id),
    action: text().notNull(),
    detail: jsonb().$type<Record<string, unknown>>().notNull().default({}),
    createdAt: createdAt(),
  },
  (t) => [index().on(t.courseId, t.id)],
);

/** Short-lived, single-use codes that students show as a QR code. */
export const checkInToken = pgTable('check_in_token', {
  tokenHash: text().primaryKey(),
  enrollmentId: bigint({ mode: 'number' }).notNull().references(() => enrollment.id),
  expiresAt: timestamp({ withTimezone: true }).notNull(),
}, (t) => [index().on(t.enrollmentId)]);

/** Draft: can be edited. Open: students can be examined. Released: students see scores. */
export const examStatus = pgEnum('exam_status', ['draft', 'open', 'released']);
export type ExamStatus = (typeof examStatus.enumValues)[number];

export const exam = pgTable('exam', {
  id: id(),
  courseId: bigint({ mode: 'number' }).notNull().references(() => course.id),
  title: text().notNull(),
  status: examStatus().notNull().default('draft'),
  /** Goes up with each edit, so that two editors cannot silently overwrite each other. */
  version: integer().notNull().default(1),
  createdAt: createdAt(),
}, (t) => [index().on(t.courseId)]);

/** A group of interchangeable questions. Each is worth the same, so every student's total is the same. */
export const examTopic = pgTable('exam_topic', {
  id: id(),
  examId: bigint({ mode: 'number' }).notNull().references(() => exam.id),
  position: integer().notNull(),
  name: text().notNull(),
  /** How many questions each student gets from this topic. */
  draw: integer().notNull(),
  points: points().notNull(),
}, (t) => [index().on(t.examId)]);

export const examQuestion = pgTable('exam_question', {
  id: id(),
  topicId: bigint({ mode: 'number' }).notNull().references(() => examTopic.id, { onDelete: 'cascade' }),
  position: integer().notNull(),
  title: text().notNull(),
  /** PrairieLearn question ID. Null for a question that is only a written prompt. */
  qid: text(),
  prompt: text().notNull().default(''),
}, (t) => [index().on(t.topicId)]);

export const rubricItem = pgTable('rubric_item', {
  id: id(),
  questionId: bigint({ mode: 'number' }).notNull().references(() => examQuestion.id, { onDelete: 'cascade' }),
  position: integer().notNull(),
  description: text().notNull(),
  /** Added to the score when ticked. Negative for a deduction. */
  points: points().notNull(),
}, (t) => [index().on(t.questionId)]);

export const checkInMethod = pgEnum('check_in_method', ['qr', 'uin', 'name']);

/** One student taking one exam with one examiner. */
export const examSession = pgTable('exam_session', {
  id: id(),
  examId: bigint({ mode: 'number' }).notNull().references(() => exam.id),
  enrollmentId: bigint({ mode: 'number' }).notNull().references(() => enrollment.id),
  examinerId: bigint({ mode: 'number' }).notNull().references(() => person.id),
  method: checkInMethod().notNull(),
  startedAt: createdAt(),
  finishedAt: timestamp({ withTimezone: true }),
  /** A voided session does not count, and lets the student start again. */
  voidedAt: timestamp({ withTimezone: true }),
}, (t) => [uniqueIndex('exam_session_one_active').on(t.examId, t.enrollmentId).where(isNull(t.voidedAt)), index().on(t.enrollmentId)]);

export const sessionQuestion = pgTable('session_question', {
  id: id(),
  sessionId: bigint({ mode: 'number' }).notNull().references(() => examSession.id),
  questionId: bigint({ mode: 'number' }).notNull().references(() => examQuestion.id),
  position: integer().notNull(),
  seed: text().notNull(),
  /** The question's generated values and correct answers. Saved the first time it is shown. */
  variant: jsonb().$type<Record<string, unknown>>(),
  /** Set when the examiner swapped this question for another. */
  replacedAt: timestamp({ withTimezone: true }),
  replaceReason: text(),
  /** Rubric items ticked. Null until scored, which is different from scored with none ticked. */
  ticked: bigint({ mode: 'number' }).array(),
  adjustment: points().notNull().default(0),
  notes: text().notNull().default(''),
  revision: integer().notNull().default(0),
}, (t) => [index().on(t.sessionId)]);
