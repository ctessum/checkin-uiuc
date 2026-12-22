import { createTRPCClient, httpLink } from '@trpc/client';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, expect, test } from 'vitest';

import { createApp } from './app.ts';
import { readConfig } from './config.ts';
import { connectEmbedded, connectPostgres, type Connection } from './db.ts';
import type { AppRouter } from './router.ts';
import { course, enrollment, loginSession, person } from './schema.ts';
import { seed } from './seed.ts';

const origin = 'http://localhost:5173';
let connection: Connection;
let app: ReturnType<typeof createApp>;
const people: Record<string, number> = {};
let courseId: number;

// TEST_DATABASE_URL must point at a throwaway database: its rows are deleted.
beforeAll(async () => {
  const url = process.env.TEST_DATABASE_URL;
  connection = url ? connectPostgres(url) : await connectEmbedded();
  await connection.migrate();
});
afterAll(() => connection.close());

beforeEach(async () => {
  const { db } = connection;
  await db.execute('truncate person, course, enrollment, audit_event, login_session restart identity cascade');
  await seed(db);
  for (const p of await db.select().from(person)) people[p.upn.split('@')[0]!] = p.id;
  courseId = (await db.select().from(course))[0]!.id;
  app = createApp({ db, config: { origin, devLogin: true } });
});

async function login(who: string) {
  const res = await app.request('/api/dev/login', {
    method: 'POST', headers: { origin, 'content-type': 'application/json' }, body: JSON.stringify({ id: people[who] }),
  });
  expect(res.status).toBe(200);
  return res.headers.get('set-cookie')!.split(';')[0]!;
}

const clientFor = (cookie: string) => createTRPCClient<AppRouter>({
  links: [httpLink({
    url: `${origin}/api/trpc`, headers: { origin, cookie },
    fetch: async (url, init) => app.request(String(url), init as RequestInit),
  })],
});
const as = async (who: string) => clientFor(await login(who));
const code = (c: string) => ({ data: { code: c } });

async function importCsv(api: Awaited<ReturnType<typeof as>>, csv: string, removeMissing = false) {
  const plan = await api.roster.preview.mutate({ courseId, csv, removeMissing });
  await api.roster.import.mutate({ courseId, csv, removeMissing, fingerprint: plan.fingerprint });
  return plan;
}

test('each role sees a different view of a course', async () => {
  const [instructor, ta, student] = [await as('dev-instructor'), await as('dev-ta'), await as('dev-student1')];
  expect((await instructor.courses.get.query({ courseId })).role).toBe('instructor');
  expect((await ta.courses.get.query({ courseId })).role).toBe('ta');
  expect((await student.courses.get.query({ courseId })).role).toBe('student');

  expect((await instructor.roster.list.query({ courseId })).filter((p) => p.uin)).toHaveLength(2);
  const taView = await ta.roster.list.query({ courseId });
  expect(taView).toHaveLength(4);
  expect(taView.every((p) => p.uin === null)).toBe(true);
  await expect(student.roster.list.query({ courseId })).rejects.toMatchObject(code('FORBIDDEN'));
});

test('only instructors can change or audit a course', async () => {
  for (const who of ['dev-ta', 'dev-student1']) {
    const api = await as(who);
    const attempts = [
      () => api.roster.setRole.mutate({ courseId, upn: who, role: 'instructor' }),
      () => api.roster.remove.mutate({ courseId, enrollmentId: 1 }),
      () => api.roster.preview.mutate({ courseId, csv: 'netid\nx1', removeMissing: false }),
      () => api.roster.import.mutate({ courseId, csv: 'netid\nx1', removeMissing: false, fingerprint: '' }),
      () => api.audit.list.query({ courseId }),
      () => api.courses.create.mutate({ name: 'Mine', term: 'Now' }),
    ];
    for (const attempt of attempts) await expect(attempt()).rejects.toMatchObject(code('FORBIDDEN'));
  }
});

test('courses are invisible to outsiders and removed people', async () => {
  const instructor = await as('dev-instructor');
  const other = await instructor.courses.create.mutate({ name: 'Other', term: 'Spring' });
  const ta = await as('dev-ta');
  await expect(ta.courses.get.query({ courseId: other.id })).rejects.toMatchObject(code('NOT_FOUND'));
  await expect(ta.courses.get.query({ courseId: 9999 })).rejects.toMatchObject(code('NOT_FOUND'));

  const row = (await instructor.roster.list.query({ courseId })).find((p) => p.role === 'ta')!;
  // An enrollment can only be changed through its own course.
  await expect(instructor.roster.remove.mutate({ courseId: other.id, enrollmentId: row.id })).rejects.toMatchObject(code('NOT_FOUND'));
  await instructor.roster.remove.mutate({ courseId, enrollmentId: row.id });
  await expect(ta.roster.list.query({ courseId })).rejects.toMatchObject(code('NOT_FOUND'));
  expect(await ta.courses.list.query()).toEqual([]);
});

test('requires login, and rejects expired, logged-out and cross-site requests', async () => {
  const anonymous = clientFor('');
  expect(await anonymous.me.query()).toBeNull();
  await expect(anonymous.courses.list.query()).rejects.toMatchObject(code('UNAUTHORIZED'));

  const cookie = await login('dev-ta');
  const post = (path: string, headers: Record<string, string>) => app.request(path, { method: 'POST', headers: { cookie, ...headers } });
  expect((await post('/api/logout', { origin: 'https://evil.example' })).status).toBe(403);
  expect((await post('/api/logout', {})).status).toBe(403);
  expect(await clientFor(cookie).me.query()).not.toBeNull();
  expect((await post('/api/logout', { origin })).status).toBe(200);
  expect(await clientFor(cookie).me.query()).toBeNull();

  const second = await login('dev-ta');
  await connection.db.update(loginSession).set({ expiresAt: new Date(0) });
  expect(await clientFor(second).me.query()).toBeNull();
});

test('development login cannot be switched on for a real site', async () => {
  expect(() => readConfig({ DEV_LOGIN: '1', APP_ORIGIN: 'https://checkin.example.edu' })).toThrow();
  expect(() => readConfig({ DEV_LOGIN: '1', NODE_ENV: 'production' })).toThrow();
  const real = createApp({ db: connection.db, config: { origin, devLogin: false } });
  expect((await real.request('/api/dev/people')).status).toBe(404);
  expect((await real.request('/api/dev/login', { method: 'POST', headers: { origin }, body: '{"id":1}' })).status).toBe(404);
});

test('a course always keeps an instructor', async () => {
  const api = await as('dev-instructor');
  const me = (await api.roster.list.query({ courseId })).find((p) => p.role === 'instructor')!;
  await expect(api.roster.remove.mutate({ courseId, enrollmentId: me.id })).rejects.toMatchObject(code('BAD_REQUEST'));
  await expect(api.roster.setRole.mutate({ courseId, upn: me.upn, role: 'student' })).rejects.toMatchObject(code('BAD_REQUEST'));
  expect((await api.courses.get.query({ courseId })).role).toBe('instructor');
  expect(await api.audit.list.query({ courseId })).toEqual([]);
});

test('import adds, updates, removes and restores students, and records it', async () => {
  const api = await as('dev-instructor');
  // Student 1 keeps a UIN and name the file leaves blank; the TA is left alone.
  const plan = await importCsv(api, 'netid,uin,name\ndev-student1,,\ndev-ta,,Changed\nnew1,000000009,New One\n', true);
  expect(plan).toMatchObject({ unchanged: 1, staff: ['dev-ta@illinois.edu'], missing: ['dev-student2@illinois.edu'] });
  let roster = await api.roster.list.query({ courseId });
  const find = (upn: string) => roster.find((p) => p.upn === `${upn}@illinois.edu`);
  expect(find('dev-student1')).toMatchObject({ uin: '000000002', name: 'Dev Student One' });
  expect(find('dev-ta')).toMatchObject({ role: 'ta', name: 'Dev TA' });
  expect(find('dev-student2')).toMatchObject({ active: false });
  expect(find('new1')).toMatchObject({ role: 'student', active: true, uin: '000000009' });

  await importCsv(api, 'netid,name\ndev-student2,Renamed\n');
  roster = await api.roster.list.query({ courseId });
  expect(find('dev-student2')).toMatchObject({ active: true, uin: '000000003', name: 'Renamed' });
  expect(find('new1')).toMatchObject({ active: true });

  const log = await api.audit.list.query({ courseId });
  expect(log.map((e) => e.detail)).toMatchObject([
    { restored: ['dev-student2@illinois.edu'] },
    { added: ['new1@illinois.edu'], removed: ['dev-student2@illinois.edu'] },
  ]);
});

test('import never restores staff access', async () => {
  const api = await as('dev-instructor');
  const ta = (await api.roster.list.query({ courseId })).find((p) => p.role === 'ta')!;
  await api.roster.remove.mutate({ courseId, enrollmentId: ta.id });
  await importCsv(api, 'netid\ndev-ta\n');
  expect((await api.roster.list.query({ courseId })).find((p) => p.id === ta.id)).toMatchObject({ role: 'student', active: true });
});

test('import can swap UINs but refuses duplicates', async () => {
  const api = await as('dev-instructor');
  await importCsv(api, 'netid,uin\ndev-student1,000000003\ndev-student2,000000002\n');
  const roster = await api.roster.list.query({ courseId });
  expect(roster.find((p) => p.upn.startsWith('dev-student1'))?.uin).toBe('000000003');

  const csv = 'netid,uin\nnew1,000000003\n';
  const plan = await api.roster.preview.mutate({ courseId, csv, removeMissing: false });
  expect(plan.errors).toMatchObject([{ line: 2 }]);
  await expect(api.roster.import.mutate({ courseId, csv, removeMissing: false, fingerprint: plan.fingerprint })).rejects.toMatchObject(code('BAD_REQUEST'));
});

test('import refuses to apply a plan that is out of date', async () => {
  const api = await as('dev-instructor');
  const input = { courseId, csv: 'netid\nnew1\n', removeMissing: true };
  const { fingerprint } = await api.roster.preview.mutate(input);
  await api.roster.setRole.mutate({ courseId, upn: 'late1', role: 'student' });
  await expect(api.roster.import.mutate({ ...input, fingerprint })).rejects.toMatchObject(code('CONFLICT'));
});

test('one course cannot change another course\'s records', async () => {
  const api = await as('dev-instructor');
  const other = await api.courses.create.mutate({ name: 'Other', term: 'Spring' });
  const input = { courseId: other.id, csv: 'netid,uin,name\ndev-student1,000000008,Wrong\n', removeMissing: true };
  const { fingerprint } = await api.roster.preview.mutate(input);
  await api.roster.import.mutate({ ...input, fingerprint });
  const rows = await connection.db.select().from(enrollment).where(eq(enrollment.courseId, courseId));
  expect(rows.map((r) => r.name)).toEqual(['Dev Instructor', 'Dev TA', 'Dev Student One', 'Dev Student Two']);
  expect(rows.every((r) => r.active && r.uin !== '000000008')).toBe(true);
});

test('two instructors cannot remove each other at the same moment', async () => {
  const a = await as('dev-instructor');
  await a.roster.setRole.mutate({ courseId, upn: 'dev-ta', role: 'instructor' });
  const b = await as('dev-ta');
  const [ra, rb] = (await a.roster.list.query({ courseId })).filter((p) => p.role === 'instructor');
  const results = await Promise.allSettled([
    a.roster.remove.mutate({ courseId, enrollmentId: ra!.upn.startsWith('dev-ta') ? ra!.id : rb!.id }),
    b.roster.remove.mutate({ courseId, enrollmentId: ra!.upn.startsWith('dev-ta') ? rb!.id : ra!.id }),
  ]);
  expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
});
