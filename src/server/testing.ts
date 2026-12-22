/** Shared by the server tests: a fresh seeded database and app for each test. */
import { createTRPCClient, httpLink } from '@trpc/client';
import { TRPCError } from '@trpc/server';
import { afterAll, beforeAll, beforeEach, expect } from 'vitest';

import { createApp } from './app.ts';
import { connectEmbedded, connectPostgres, type Connection } from './db.ts';
import type { Renderer } from './renderer.ts';
import type { AppRouter } from './router.ts';
import { course, person } from './schema.ts';
import { seed } from './seed.ts';

export const origin = 'http://localhost:5173';
export let connection: Connection;
export let app: ReturnType<typeof createApp>;
export let courseId: number;
const people: Record<string, number> = {};

/** Stands in for the rendering service. Each variant it makes is different, unlike the real one. */
export const fakeRenderer: Renderer & { down: boolean } = {
  down: false,
  origin: 'http://localhost:3456',
  list: async () => [{ qid: 'topic/b1', title: 'B1', topic: 'Topic' }],
  makeVariant: async (qid, seed) => {
    if (fakeRenderer.down) throw new TRPCError({ code: 'BAD_GATEWAY', message: 'Down.' });
    expect(Number.parseInt(seed, 36), 'PrairieLearn cannot use larger seeds').toBeLessThan(2 ** 32);
    return { qid, seed, params: { n: Math.random() }, true_answer: { x: 42 } };
  },
  page: async (variant, showAnswer) => `<p>${JSON.stringify(variant)}${showAnswer ? ' with answer' : ''}</p>`,
};

// TEST_DATABASE_URL must point at a throwaway database: its rows are deleted.
beforeAll(async () => {
  const url = process.env.TEST_DATABASE_URL;
  connection = url ? connectPostgres(url) : await connectEmbedded();
  await connection.migrate();
});
afterAll(() => connection.close());

beforeEach(async () => {
  const { db } = connection;
  await db.execute('truncate person, course, login_session restart identity cascade');
  await seed(db);
  for (const p of await db.select().from(person)) people[p.upn.split('@')[0]!] = p.id;
  courseId = (await db.select().from(course))[0]!.id;
  fakeRenderer.down = false;
  app = createApp({ db, config: { origin, devLogin: true }, renderer: fakeRenderer });
});

export async function login(who: string) {
  const res = await app.request('/api/dev/login', {
    method: 'POST', headers: { origin, 'content-type': 'application/json' }, body: JSON.stringify({ id: people[who] }),
  });
  expect(res.status).toBe(200);
  return res.headers.get('set-cookie')!.split(';')[0]!;
}

export const request = async (path: string, cookie: string) => app.request(path, { headers: { cookie } });

export const clientFor = (cookie: string) => createTRPCClient<AppRouter>({
  links: [httpLink({
    url: `${origin}/api/trpc`, headers: { origin, cookie },
    fetch: async (url, init) => app.request(String(url), init as RequestInit),
  })],
});
export const as = async (who: string) => clientFor(await login(who));
export const code = (c: string) => ({ data: { code: c } });
