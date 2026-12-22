import { bigint, boolean, index, jsonb, pgEnum, pgTable, text, timestamp, unique } from 'drizzle-orm/pg-core';

const id = () => bigint({ mode: 'number' }).primaryKey().generatedAlwaysAsIdentity();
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
