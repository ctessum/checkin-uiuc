import { createHash, randomBytes } from 'node:crypto';

import { and, eq, gt, lt } from 'drizzle-orm';

import type { Db } from './db.ts';
import { loginSession, person } from './schema.ts';

export const SESSION_HOURS = 12;
const hash = (token: string) => createHash('sha256').update(token).digest('hex');

export type Person = typeof person.$inferSelect;

/** Every login method, now or later, ends by calling this with a verified person. */
export async function startSession(db: Db, personId: number): Promise<string> {
  const token = randomBytes(32).toString('base64url');
  await db.delete(loginSession).where(lt(loginSession.expiresAt, new Date()));
  await db.insert(loginSession).values({
    tokenHash: hash(token),
    personId,
    expiresAt: new Date(Date.now() + SESSION_HOURS * 3600_000),
  });
  return token;
}

export async function findSession(db: Db, token: string | undefined): Promise<Person | null> {
  if (!token) return null;
  const [row] = await db
    .select({ person })
    .from(loginSession)
    .innerJoin(person, eq(person.id, loginSession.personId))
    .where(and(eq(loginSession.tokenHash, hash(token)), gt(loginSession.expiresAt, new Date())));
  return row?.person ?? null;
}

export async function endSession(db: Db, token: string) {
  await db.delete(loginSession).where(eq(loginSession.tokenHash, hash(token)));
}
