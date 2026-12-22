/**
 * Minimal rendering service. Listens on localhost only and has no authentication.
 * `/variants` returns correct answers: only the app's backend may ever call it.
 */
import { createRequire } from 'node:module';
import * as path from 'node:path';

import { COURSE_DIR, PL_DIR, assets, grade, init, makeVariant, pl, render } from './renderer.js';

const express = createRequire(path.join(PL_DIR, 'apps/prairielearn/package.json'))('express');
const { compiledScriptTag } = await pl('lib/assets');

await init();

/** Express 4 does not catch rejected promises, which would otherwise stop the process. */
const handle = (fn: (req: any, res: any) => Promise<void>) => (req: any, res: any, next: any) => {
  fn(req, res).catch(next);
};

const app = express();
app.use(express.json({ limit: '10mb' }));
assets.applyMiddleware(app);
app.use('/files/course', express.static(path.join(COURSE_DIR, 'clientFilesCourse')));
app.use('/files/question', (req: any, res: any, next: any) => {
  const match = /^\/([\w/-]+?)\/([^/]+)$/.exec(decodeURIComponent(req.path));
  if (!match) return next();
  res.sendFile(match[2], {
    root: path.join(COURSE_DIR, 'questions', match[1], 'clientFilesQuestion'),
  });
});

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

/** Page for looking at a question in a browser: /demo/<qid>?seed=abc&answer=1 */
app.get(/^\/demo\/(.+)$/, handle(async (req, res) => {
  const variant = await makeVariant(req.params[0], String(req.query.seed ?? 'abc'));
  const html = await render(variant, { showAnswer: req.query.answer === '1' });
  const nodeModule = assets.nodeModulesAssetPath;
  res.send(`<!doctype html><html lang="en"><head><meta charset="utf-8">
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
${html.extraHeadersHtml}</head><body><main class="container my-3">
<form class="question-form">${html.questionHtml}</form>
${html.answerHtml ? `<h2>Answer</h2>${html.answerHtml}` : ''}</main></body></html>`);
}));

app.use((err: any, _req: any, res: any, _next: any) => {
  res.status(err.status ?? 500).json({ error: err.message });
});

const port = Number(process.env.PORT ?? 3456);
app.listen(port, '127.0.0.1', () => {
  console.log(`ready after ${Math.round(process.uptime() * 1000)} ms on http://127.0.0.1:${port}`);
});
