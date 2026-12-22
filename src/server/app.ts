import { trpcServer } from '@hono/trpc-server';
import { asc, eq } from 'drizzle-orm';
import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import { secureHeaders } from 'hono/secure-headers';

import type { Config } from './config.ts';
import type { Db } from './db.ts';
import { appRouter, type Context } from './router.ts';
import { person } from './schema.ts';
import { endSession, findSession, SESSION_HOURS, startSession } from './session.ts';

export function createApp({ db, config }: { db: Db; config: Config }) {
  const app = new Hono();
  const secure = config.origin.startsWith('https:');
  // Browsers only accept the __Host- prefix over HTTPS, and it stops other subdomains from setting the cookie.
  const cookie = secure ? '__Host-session' : 'session';
  const cookieOptions = { httpOnly: true, secure, sameSite: 'Lax', path: '/' } as const;

  app.use(secureHeaders({
    contentSecurityPolicy: {
      defaultSrc: ["'self'"], imgSrc: ["'self'", 'data:'], objectSrc: ["'none'"], frameAncestors: ["'none'"], baseUri: ["'none'"],
    },
  }));
  app.use('/api/*', bodyLimit({ maxSize: 2_000_000 }));
  // Another site's page must not be able to act with a logged-in person's cookie.
  app.use('/api/*', async (c, next) => {
    if (c.req.method !== 'GET' && c.req.method !== 'HEAD' && c.req.header('origin') !== config.origin) {
      return c.json({ error: 'Request came from another site.' }, 403);
    }
    await next();
    c.header('Cache-Control', 'no-store');
  });

  app.get('/api/health', (c) => c.json({ ok: true }));

  app.post('/api/logout', async (c) => {
    const token = getCookie(c, cookie);
    if (token) await endSession(db, token);
    deleteCookie(c, cookie, cookieOptions);
    return c.json({ ok: true });
  });

  if (config.devLogin) {
    app.get('/api/dev/people', async (c) =>
      c.json(await db.select({ id: person.id, upn: person.upn, name: person.name }).from(person).orderBy(asc(person.id)).limit(50)));
    app.post('/api/dev/login', async (c) => {
      const { id } = await c.req.json<{ id: number }>();
      const [who] = await db.select().from(person).where(eq(person.id, Number(id)));
      if (!who) return c.json({ error: 'No such person.' }, 404);
      setCookie(c, cookie, await startSession(db, who.id), { ...cookieOptions, maxAge: SESSION_HOURS * 3600 });
      return c.json({ ok: true });
    });
  }

  app.use('/api/trpc/*', trpcServer({
    endpoint: '/api/trpc',
    router: appRouter,
    createContext: async (_opts, c): Promise<Context> => ({ db, person: await findSession(db, getCookie(c, cookie)) }),
    onError: ({ error, path }) => {
      if (error.code === 'INTERNAL_SERVER_ERROR') console.error(`${path}:`, error.cause ?? error);
    },
  }));
  app.all('/api/*', (c) => c.json({ error: 'Not found.' }, 404));
  return app;
}
