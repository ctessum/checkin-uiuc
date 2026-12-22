import { initTRPC, TRPCError } from '@trpc/server';
import { and, asc, desc, eq, lt } from 'drizzle-orm';
import { z } from 'zod';

import type { Db } from './db.ts';
import { normalizeUpn } from './roster-csv.ts';
import { applyImport, lockCourse, planImport } from './roster.ts';
import { auditEvent, course, enrollment, person, type Role } from './schema.ts';
import type { Person } from './session.ts';

export interface Context extends Record<string, unknown> {
  db: Db;
  person: Person | null;
}

const t = initTRPC.context<Context>().create({
  errorFormatter: ({ shape, error }) => {
    // Database errors can contain personal data, so only deliberate messages reach the browser.
    const message = error.code === 'INTERNAL_SERVER_ERROR' ? 'Something went wrong.' : shape.message;
    return { ...shape, message, data: { ...shape.data, stack: undefined } };
  },
});

const loggedIn = t.procedure.use(({ ctx, next }) => {
  if (!ctx.person) throw new TRPCError({ code: 'UNAUTHORIZED', message: 'Please log in.' });
  return next({ ctx: { db: ctx.db, person: ctx.person } });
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

const member = inCourse('instructor', 'ta', 'student');
const staff = inCourse('instructor', 'ta');
const instructor = inCourse('instructor');

async function activeRole(db: Db, courseId: number, personId: number): Promise<Role | undefined> {
  const [row] = await db.select({ role: enrollment.role }).from(enrollment)
    .where(and(eq(enrollment.courseId, courseId), eq(enrollment.personId, personId), eq(enrollment.active, true)));
  return row?.role;
}

/**
 * Runs an instructor's change with the course locked, then checks that the
 * course still has an instructor. Any error undoes the whole change.
 */
async function changeCourse<T>(ctx: { db: Db; person: Person }, courseId: number, change: (tx: Db) => Promise<T>): Promise<T> {
  return ctx.db.transaction(async (tx) => {
    await lockCourse(tx, courseId);
    // The role may have changed while this request waited for the lock.
    if ((await activeRole(tx, courseId, ctx.person.id)) !== 'instructor') {
      throw new TRPCError({ code: 'FORBIDDEN', message: 'You do not have access to this.' });
    }
    const result = await change(tx);
    const [left] = await tx.select({ id: enrollment.id }).from(enrollment)
      .where(and(eq(enrollment.courseId, courseId), eq(enrollment.role, 'instructor'), eq(enrollment.active, true))).limit(1);
    if (!left) throw new TRPCError({ code: 'BAD_REQUEST', message: 'A course needs at least one instructor.' });
    return result;
  });
}

const upnInput = z.string().max(200).transform((value, zodCtx) => {
  const upn = normalizeUpn(value);
  if (upn) return upn;
  zodCtx.addIssue({ code: 'custom', message: 'Enter a valid NetID.' });
  return z.NEVER;
});
const importInput = z.object({ csv: z.string().max(1_000_000), removeMissing: z.boolean() });

export const appRouter = t.router({
  me: t.procedure.query(({ ctx }) =>
    ctx.person && { upn: ctx.person.upn, name: ctx.person.name, canCreateCourses: ctx.person.canCreateCourses }),

  courses: t.router({
    list: loggedIn.query(({ ctx }) =>
      ctx.db.select({ id: course.id, name: course.name, term: course.term, role: enrollment.role })
        .from(enrollment).innerJoin(course, eq(course.id, enrollment.courseId))
        .where(and(eq(enrollment.personId, ctx.person.id), eq(enrollment.active, true)))
        .orderBy(desc(course.id))),

    create: loggedIn
      .input(z.object({ name: z.string().trim().min(1).max(200), term: z.string().trim().min(1).max(50) }))
      .mutation(({ ctx, input }) => {
        if (!ctx.person.canCreateCourses) throw new TRPCError({ code: 'FORBIDDEN', message: 'You cannot create courses.' });
        return ctx.db.transaction(async (tx) => {
          const [created] = await tx.insert(course).values(input).returning({ id: course.id });
          const courseId = created!.id;
          await tx.insert(enrollment).values({ courseId, personId: ctx.person.id, role: 'instructor', name: ctx.person.name });
          await tx.insert(auditEvent).values({ courseId, actorId: ctx.person.id, action: 'course.create', detail: input });
          return { id: courseId };
        });
      }),

    get: member.query(async ({ ctx, input }) => {
      const [row] = await ctx.db.select({ id: course.id, name: course.name, term: course.term })
        .from(course).where(eq(course.id, input.courseId));
      return { ...row!, role: ctx.role };
    }),
  }),

  roster: t.router({
    list: staff.query(async ({ ctx, input }) => {
      const rows = await ctx.db
        .select({
          id: enrollment.id, upn: person.upn, rosterName: enrollment.name, loginName: person.name,
          uin: enrollment.uin, role: enrollment.role, active: enrollment.active,
        })
        .from(enrollment).innerJoin(person, eq(person.id, enrollment.personId))
        .where(eq(enrollment.courseId, input.courseId))
        .orderBy(asc(enrollment.role), asc(person.upn));
      const isInstructor = ctx.role === 'instructor';
      return rows.filter((r) => isInstructor || r.active).map(({ rosterName, loginName, uin, ...r }) => ({
        ...r, name: rosterName ?? loginName, uin: isInstructor ? uin : null,
      }));
    }),

    /** Shows what an import would do, without changing anything. */
    preview: instructor.input(importInput).mutation(({ ctx, input }) =>
      planImport(ctx.db, input.courseId, input.csv, input.removeMissing)),

    import: instructor.input(importInput.extend({ fingerprint: z.string() })).mutation(({ ctx, input }) =>
      changeCourse(ctx, input.courseId, async (tx) => {
        const plan = await planImport(tx, input.courseId, input.csv, input.removeMissing);
        if (plan.fingerprint !== input.fingerprint) {
          throw new TRPCError({ code: 'CONFLICT', message: 'The roster changed since you reviewed this. Please review it again.' });
        }
        await applyImport(tx, input.courseId, plan);
        const upns = (kind: string) => plan.changes.filter((c) => c.kind === kind).map((c) => c.upn);
        const detail = { added: upns('add'), restored: upns('restore'), updated: upns('update'), removed: upns('remove') };
        await tx.insert(auditEvent).values({ courseId: input.courseId, actorId: ctx.person.id, action: 'roster.import', detail });
        return { changed: plan.changes.length };
      })),

    /** Adds someone by NetID, or changes the role of someone already there. */
    setRole: instructor.input(z.object({ upn: upnInput, role: z.enum(['instructor', 'ta', 'student']) }))
      .mutation(({ ctx, input }) => changeCourse(ctx, input.courseId, async (tx) => {
        const { courseId, upn, role } = input;
        await tx.insert(person).values({ upn }).onConflictDoNothing();
        const [target] = await tx.select().from(person).where(eq(person.upn, upn));
        const from = (await activeRole(tx, courseId, target!.id)) ?? null;
        await tx.insert(enrollment).values({ courseId, personId: target!.id, role })
          .onConflictDoUpdate({ target: [enrollment.courseId, enrollment.personId], set: { role, active: true } });
        await tx.insert(auditEvent).values({ courseId, actorId: ctx.person.id, action: 'roster.set_role', detail: { upn, from, to: role } });
      })),

    remove: instructor.input(z.object({ enrollmentId: z.number().int().positive() }))
      .mutation(({ ctx, input }) => changeCourse(ctx, input.courseId, async (tx) => {
        const { courseId, enrollmentId } = input;
        const [row] = await tx.update(enrollment).set({ active: false })
          .where(and(eq(enrollment.id, enrollmentId), eq(enrollment.courseId, courseId), eq(enrollment.active, true)))
          .returning({ personId: enrollment.personId, role: enrollment.role });
        if (!row) throw new TRPCError({ code: 'NOT_FOUND', message: 'Person not found in this course.' });
        const [target] = await tx.select({ upn: person.upn }).from(person).where(eq(person.id, row.personId));
        await tx.insert(auditEvent).values({ courseId, actorId: ctx.person.id, action: 'roster.remove', detail: { upn: target!.upn, role: row.role } });
      })),
  }),

  audit: t.router({
    list: instructor.input(z.object({ before: z.number().int().positive().optional() })).query(({ ctx, input }) =>
      ctx.db.select({ id: auditEvent.id, at: auditEvent.createdAt, actor: person.upn, action: auditEvent.action, detail: auditEvent.detail })
        .from(auditEvent).innerJoin(person, eq(person.id, auditEvent.actorId))
        .where(and(eq(auditEvent.courseId, input.courseId), input.before ? lt(auditEvent.id, input.before) : undefined))
        .orderBy(desc(auditEvent.id)).limit(100)),
  }),
});

export type AppRouter = typeof appRouter;
