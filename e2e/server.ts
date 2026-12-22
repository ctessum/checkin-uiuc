/** The real app and built pages, with a temporary database and a stand-in for the rendering service. */
import { serve } from '@hono/node-server';
import { serveStatic } from '@hono/node-server/serve-static';

import { createApp } from '../src/server/app.ts';
import { connectEmbedded } from '../src/server/db.ts';
import { seed } from '../src/server/seed.ts';

const connection = await connectEmbedded();
await connection.migrate();
await seed(connection.db);
const app = createApp({
  db: connection.db,
  config: { origin: 'http://localhost:3100', devLogin: true },
  renderer: {
    origin: 'http://localhost:3199',
    list: async () => [{ qid: 'demo/sum', title: 'Add two numbers', topic: 'Arithmetic' }],
    makeVariant: async (qid, seed) => ({ qid, seed, true_answer: { total: 5 } }),
    // Like a hostile question: tries to reach the app's page, cookies and API.
    page: async (_variant, answer) => `<!doctype html><html lang="en"><title>Question</title><p>What is 2 + 3?</p>
      ${answer ? '<p>Answer: 5</p>' : ''}<p id="out">waiting</p><script>
      (async () => {
        const tries = {
          cookie: () => document.cookie, parent: () => parent.document.title,
          api: async () => (await fetch('http://localhost:3100/api/trpc/me')).text(),
        };
        const reached = [];
        for (const [name, run] of Object.entries(tries)) try { await run(); reached.push(name); } catch {}
        document.getElementById('out').textContent = 'reached: ' + (reached.join() || 'nothing');
      })();</script></html>`,
  },
});
app.use('*', serveStatic({ root: './dist/web' }));
app.get('*', serveStatic({ path: './dist/web/index.html' }));
serve({ fetch: app.fetch, hostname: '127.0.0.1', port: 3100 });
