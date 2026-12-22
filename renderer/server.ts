/**
 * Rendering service. Browsers load only static files (GET) from here. Everything else can reveal
 * correct answers, so it needs the token that only the app's backend has.
 */
import { createHash, timingSafeEqual } from 'node:crypto';
import { createRequire } from 'node:module';
import * as path from 'node:path';

import { COURSE_DIR, PL_DIR, assets, grade, init, listQuestions, makeVariant, pl, render } from './renderer.js';

const express = createRequire(path.join(PL_DIR, 'apps/prairielearn/package.json'))('express');
const { compiledScriptTag } = await pl('lib/assets');

const token = process.env.RENDERER_TOKEN;
if (!token || token.length < 16) throw new Error('RENDERER_TOKEN must be set, with at least 16 characters.');
const digest = (value: string) => createHash('sha256').update(value).digest();
const expected = digest(`Bearer ${token}`);

await init();

/** Express 4 does not catch rejected promises, which would otherwise stop the process. */
const handle = (fn: (req: any, res: any) => Promise<void>) => (req: any, res: any, next: any) => {
  fn(req, res).catch(next);
};

const port = Number(process.env.PORT ?? 3456);
/** Address of this service as browsers see it. */
const publicUrl = new URL(process.env.PUBLIC_URL ?? `http://localhost:${port}`).href;

const app = express();
// Question pages run in a sandbox with no origin of its own, so fonts and modules need this.
app.use((_req: any, res: any, next: any) => {
  res.set('Access-Control-Allow-Origin', '*');
  next();
});
assets.applyMiddleware(app);
app.use('/files/course', express.static(path.join(COURSE_DIR, 'clientFilesCourse')));
app.use('/files/question', (req: any, res: any, next: any) => {
  const match = /^\/([\w/-]+?)\/([^/]+)$/.exec(decodeURIComponent(req.path));
  if (!match) return next();
  res.sendFile(match[2], {
    root: path.join(COURSE_DIR, 'questions', match[1], 'clientFilesQuestion'),
  });
});

app.use((req: any, res: any, next: any) => {
  if (timingSafeEqual(digest(req.get('authorization') ?? ''), expected)) return next();
  res.status(401).json({ error: 'Unauthorized' });
});
app.use(express.json({ limit: '10mb' }));

app.get('/questions', handle(async (_req, res) => {
  res.json(await listQuestions());
}));
app.post('/variants', handle(async (req, res) => {
  res.json(await makeVariant(req.body.qid, req.body.seed));
}));
app.post('/render', handle(async (req, res) => {
  const { variant, submission, showAnswer } = req.body;
  res.json(await render(variant, { submission, showAnswer }));
}));
app.post('/grade', handle(async (req, res) => {
  res.json(await grade(req.body.variant, req.body.submitted_answer));
}));

/** A complete page for one question. `<base>` makes its files load from this service. */
app.post('/page', handle(async (req, res) => {
  const html = await render(req.body.variant, { showAnswer: req.body.showAnswer === true });
  const nodeModule = assets.nodeModulesAssetPath;
  res.send(`<!doctype html><html lang="en"><head><meta charset="utf-8"><base href="${publicUrl}">
<meta name="viewport" content="width=device-width, initial-scale=1"><title>Question</title>
<meta name="mathjax-fonts-path" content="${nodeModule('@mathjax/mathjax-newcm-font')}">
<link href="${nodeModule('bootstrap/dist/css/bootstrap.min.css')}" rel="stylesheet">
<link href="${nodeModule('bootstrap-icons/font/bootstrap-icons.css')}" rel="stylesheet">
<link href="${nodeModule('@fortawesome/fontawesome-free/css/all.min.css')}" rel="stylesheet">
<link href="${assets.assetPath('stylesheets/local.css')}" rel="stylesheet">
<script src="${nodeModule('jquery/dist/jquery.min.js')}"></script>
<script src="${nodeModule('bootstrap/dist/js/bootstrap.bundle.min.js')}"></script>
${compiledScriptTag('question.ts')}
<script defer src="${nodeModule('mathjax/tex-svg.js')}"></script>
${html.extraHeadersHtml}</head><body style="display: flow-root"><div class="container my-3">
<form class="question-form">${html.questionHtml}</form>
${html.answerHtml ? `<h2>Answer</h2>${html.answerHtml}` : ''}</div>
<script>new ResizeObserver(() => parent.postMessage({ questionHeight: document.documentElement.offsetHeight }, '*'))
.observe(document.documentElement)</script></body></html>`);
}));

app.use((err: any, _req: any, res: any, _next: any) => {
  res.status(err.status ?? 500).json({ error: err.message });
});

app.listen(port, '127.0.0.1', () => {
  console.log(`ready after ${Math.round(process.uptime() * 1000)} ms on http://127.0.0.1:${port}`);
});
