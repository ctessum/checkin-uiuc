import type { Db } from './db.ts';
import { course, enrollment, person, type Role } from './schema.ts';

/** Made-up people and one course, for development. Does nothing if anyone exists. */
export async function seed(db: Db) {
  if ((await db.select().from(person).limit(1)).length) return;
  await db.transaction(async (tx) => {
    const people = await tx.insert(person).values([
      { upn: 'dev-instructor@illinois.edu', name: 'Dev Instructor', canCreateCourses: true },
      { upn: 'dev-ta@illinois.edu', name: 'Dev TA' },
      { upn: 'dev-student1@illinois.edu', name: 'Dev Student One' },
      { upn: 'dev-student2@illinois.edu', name: 'Dev Student Two' },
    ]).returning();
    const [demo] = await tx.insert(course).values({ name: 'Demo course', term: 'Spring 2027' }).returning();
    const roles: Role[] = ['instructor', 'ta', 'student', 'student'];
    await tx.insert(enrollment).values(people.map((p, i) => ({
      courseId: demo!.id, personId: p.id, role: roles[i]!, name: p.name, uin: i >= 2 ? `00000000${i}` : null,
    })));
  });
}
