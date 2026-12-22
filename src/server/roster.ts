import { createHash } from 'node:crypto';

import { TRPCError } from '@trpc/server';
import { and, eq, inArray } from 'drizzle-orm';

import type { Db } from './db.ts';
import { parseRoster, type RosterError } from './roster-csv.ts';
import { course, enrollment, person } from './schema.ts';

export interface RosterChange {
  kind: 'add' | 'restore' | 'update' | 'remove';
  upn: string;
  name: string | null;
  uin: string | null;
}

export interface RosterPlan {
  errors: RosterError[];
  changes: RosterChange[];
  unchanged: number;
  /** People in the file who are already course staff. Their role is never changed by an import. */
  staff: string[];
  /** Active students who are not in the file. */
  missing: string[];
  /** Identifies this exact plan, so that what gets applied is what was reviewed. */
  fingerprint: string;
}

/** Makes changes to one course's enrollments happen one at a time. */
export async function lockCourse(db: Db, courseId: number) {
  await db.select({ id: course.id }).from(course).where(eq(course.id, courseId)).for('update');
}

export async function planImport(db: Db, courseId: number, csv: string, removeMissing: boolean): Promise<RosterPlan> {
  const { rows, errors } = parseRoster(csv);
  const current = await db
    .select({ upn: person.upn, role: enrollment.role, active: enrollment.active, name: enrollment.name, uin: enrollment.uin })
    .from(enrollment)
    .innerJoin(person, eq(person.id, enrollment.personId))
    .where(eq(enrollment.courseId, courseId))
    .orderBy(person.upn);
  const byUpn = new Map(current.map((e) => [e.upn, e]));
  const changes: RosterChange[] = [];
  const staff: string[] = [];
  let unchanged = 0;

  // A blank in the file means "no information", so it never erases a stored value.
  for (const row of rows) {
    const old = byUpn.get(row.upn);
    const next = { upn: row.upn, name: row.name ?? old?.name ?? null, uin: row.uin ?? old?.uin ?? null };
    if (!old) changes.push({ kind: 'add', ...next });
    else if (old.active && old.role !== 'student') staff.push(row.upn);
    else if (!old.active) changes.push({ kind: 'restore', ...next });
    else if (old.name !== next.name || old.uin !== next.uin) changes.push({ kind: 'update', ...next });
    else unchanged++;
  }

  const inFile = new Set(rows.map((r) => r.upn));
  const missing = current.filter((e) => e.active && e.role === 'student' && !inFile.has(e.upn));
  if (removeMissing) for (const { upn, name, uin } of missing) changes.push({ kind: 'remove', upn, name, uin });

  const uinOwner = new Map<string, string>();
  const finalUins = new Map(current.map((e) => [e.upn, e.uin]));
  for (const c of changes) finalUins.set(c.upn, c.uin);
  for (const [upn, uin] of finalUins) {
    if (!uin) continue;
    const other = uinOwner.get(uin);
    if (other) {
      const line = rows.find((r) => r.upn === upn)?.line ?? rows.find((r) => r.upn === other)?.line ?? null;
      errors.push({ line, message: `${other} and ${upn} would have the same UIN.` });
    }
    uinOwner.set(uin, upn);
  }

  const plan = { errors, changes, unchanged, staff, missing: missing.map((e) => e.upn) };
  const fingerprint = createHash('sha256').update(JSON.stringify(plan)).digest('hex');
  return { ...plan, fingerprint };
}

/** Applies a reviewed plan. Call inside a transaction that holds the course lock. */
export async function applyImport(db: Db, courseId: number, plan: RosterPlan) {
  if (plan.errors.length) throw new TRPCError({ code: 'BAD_REQUEST', message: 'Fix the errors in the file first.' });
  const { changes } = plan;
  if (!changes.length) return;
  const upns = changes.map((c) => c.upn);
  await db.insert(person).values(upns.map((upn) => ({ upn }))).onConflictDoNothing();
  const people = await db.select().from(person).where(inArray(person.upn, upns));
  const ids = new Map(people.map((p) => [p.upn, p.id]));

  // Clear UINs first so that two students' UINs can be swapped without a clash.
  const existing = changes.filter((c) => c.kind !== 'add');
  if (existing.length) {
    await db.update(enrollment).set({ uin: null }).where(
      and(eq(enrollment.courseId, courseId), inArray(enrollment.personId, existing.map((c) => ids.get(c.upn)!))),
    );
  }
  for (const c of changes) {
    const values = { role: 'student' as const, active: c.kind !== 'remove', name: c.name, uin: c.uin };
    await db.insert(enrollment)
      .values({ courseId, personId: ids.get(c.upn)!, ...values })
      .onConflictDoUpdate({ target: [enrollment.courseId, enrollment.personId], set: values });
  }
}
