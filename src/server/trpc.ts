import { initTRPC, TRPCError } from '@trpc/server';
import { and, eq } from 'drizzle-orm';
import { z } from 'zod';

import type { Db } from './db.ts';
import type { Renderer } from './renderer.ts';
import { lockCourse } from './roster.ts';
import { auditEvent, enrollment, type Role } from './schema.ts';
import type { Person } from './session.ts';

export interface Context extends Record<string, unknown> {
  db: Db;
  person: Person | null;
  renderer: Renderer | null;
}

export const t = initTRPC.context<Context>().create({
  errorFormatter: ({ shape, error }) => {
    // Database errors can contain personal data, so only deliberate messages reach the browser.
    const message = error.code === 'INTERNAL_SERVER_ERROR' ? 'Something went wrong.' : shape.message;
    return { ...shape, message, data: { ...shape.data, stack: undefined } };
  },
});

export const loggedIn = t.procedure.use(({ ctx, next }) => {
  if (!ctx.person) throw new TRPCError({ code: 'UNAUTHORIZED', message: 'Please log in.' });
  return next({ ctx: { ...ctx, person: ctx.person } });
});

/** A procedure on one course, limited to active members with one of the given roles. */
const inCourse = (...roles: Role[]) =>
  loggedIn.input(z.object({ courseId: z.number().int().positive() })).use(async ({ ctx, input, next }) => {
    const role = await activeRole(ctx.db, input.courseId, ctx.person.id);
    // Outsiders get the same answer whether or not the course exists.
    if (!role) throw new TRPCError({ code: 'NOT_FOUND', message: 'Course not found.' });
    if (!roles.includes(role)) throw new TRPCError({ code: 'FORBIDDEN', message: 'You do not have access to this.' });
    return next({ ctx: { ...ctx, role } });
  });

export const member = inCourse('instructor', 'ta', 'student');
export const staff = inCourse('instructor', 'ta');
export const instructor = inCourse('instructor');

export async function activeRole(db: Db, courseId: number, personId: number): Promise<Role | undefined> {
  const [row] = await db.select({ role: enrollment.role }).from(enrollment)
    .where(and(eq(enrollment.courseId, courseId), eq(enrollment.personId, personId), eq(enrollment.active, true)));
  return row?.role;
}

/** Runs an instructor's change with the course locked. Any error undoes the whole change. */
export async function changeCourse<T>(ctx: { db: Db; person: Person }, courseId: number, change: (tx: Db) => Promise<T>): Promise<T> {
  return ctx.db.transaction(async (tx) => {
    await lockCourse(tx, courseId);
    // The role may have changed while this request waited for the lock.
    if ((await activeRole(tx, courseId, ctx.person.id)) !== 'instructor') {
      throw new TRPCError({ code: 'FORBIDDEN', message: 'You do not have access to this.' });
    }
    return change(tx);
  });
}

export async function audit(db: Db, courseId: number, actor: Person, action: string, detail: Record<string, unknown>) {
  await db.insert(auditEvent).values({ courseId, actorId: actor.id, action, detail });
}
