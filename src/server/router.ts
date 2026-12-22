import { type inferRouterOutputs, TRPCError } from '@trpc/server';
import { and, asc, desc, eq, lt } from 'drizzle-orm';
import { z } from 'zod';

import type { Db } from './db.ts';
import { examsRouter } from './exam-router.ts';
import { normalizeUpn } from './roster-csv.ts';
import { applyImport, planImport } from './roster.ts';
import { auditEvent, course, enrollment, person } from './schema.ts';
import { checkInRouter, sessionsRouter } from './session-router.ts';
import { activeRole, audit, changeCourse, instructor, loggedIn, member, staff, t } from './trpc.ts';

/** Call at the end of a change that could leave a course with nobody in charge. */
async function requireInstructor(db: Db, courseId: number) {
  const [left] = await db.select({ id: enrollment.id }).from(enrollment)
    .where(and(eq(enrollment.courseId, courseId), eq(enrollment.role, 'instructor'), eq(enrollment.active, true))).limit(1);
  if (!left) throw new TRPCError({ code: 'BAD_REQUEST', message: 'A course needs at least one instructor.' });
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
          await audit(tx, courseId, ctx.person, 'course.create', input);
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
        await audit(tx, input.courseId, ctx.person, 'roster.import', detail);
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
        await requireInstructor(tx, courseId);
        await audit(tx, courseId, ctx.person, 'roster.set_role', { upn, from, to: role });
      })),

    remove: instructor.input(z.object({ enrollmentId: z.number().int().positive() }))
      .mutation(({ ctx, input }) => changeCourse(ctx, input.courseId, async (tx) => {
        const { courseId, enrollmentId } = input;
        const [row] = await tx.update(enrollment).set({ active: false })
          .where(and(eq(enrollment.id, enrollmentId), eq(enrollment.courseId, courseId), eq(enrollment.active, true)))
          .returning({ personId: enrollment.personId, role: enrollment.role });
        if (!row) throw new TRPCError({ code: 'NOT_FOUND', message: 'Person not found in this course.' });
        const [target] = await tx.select({ upn: person.upn }).from(person).where(eq(person.id, row.personId));
        await requireInstructor(tx, courseId);
        await audit(tx, courseId, ctx.person, 'roster.remove', { upn: target!.upn, role: row.role });
      })),
  }),

  exams: examsRouter,
  checkIn: checkInRouter,
  sessions: sessionsRouter,

  audit: t.router({
    list: instructor.input(z.object({ before: z.number().int().positive().optional() })).query(({ ctx, input }) =>
      ctx.db.select({ id: auditEvent.id, at: auditEvent.createdAt, actor: person.upn, action: auditEvent.action, detail: auditEvent.detail })
        .from(auditEvent).innerJoin(person, eq(person.id, auditEvent.actorId))
        .where(and(eq(auditEvent.courseId, input.courseId), input.before ? lt(auditEvent.id, input.before) : undefined))
        .orderBy(desc(auditEvent.id)).limit(100)),
  }),
});

export type AppRouter = typeof appRouter;
export type RouterOutputs = inferRouterOutputs<AppRouter>;
