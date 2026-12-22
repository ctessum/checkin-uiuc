import { mkdirSync } from 'node:fs';

import { serve } from '@hono/node-server';
import { serveStatic } from '@hono/node-server/serve-static';

import { createApp } from './app.ts';
import { readConfig } from './config.ts';
import { connectEmbedded, connectPostgres } from './db.ts';
import { httpRenderer } from './renderer.ts';
import { seed } from './seed.ts';

const config = readConfig(process.env);
const url = process.env.DATABASE_URL;
if (!url && !config.devLogin) throw new Error('Set DATABASE_URL.');

if (!url) mkdirSync('.data', { recursive: true });
const connection = url ? connectPostgres(url) : await connectEmbedded('.data/pg');
if (config.devLogin) {
  await connection.migrate();
  await seed(connection.db);
}

const renderer = config.renderer && httpRenderer(config.renderer);
const app = createApp({ db: connection.db, config, renderer });
app.use('*', serveStatic({ root: './dist/web' }));
app.get('*', serveStatic({ path: './dist/web/index.html' }));

const hostname = process.env.HOST ?? '127.0.0.1';
const port = Number(process.env.PORT ?? 3000);
const server = serve({ fetch: app.fetch, hostname, port }, () => console.log(`API on http://${hostname}:${port}`));

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => server.close(() => void connection.close().then(() => process.exit(0))));
}
