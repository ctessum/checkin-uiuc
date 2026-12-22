# Rendering service

Shows PrairieLearn questions for the app, using PrairieLearn's own code.

`GET` requests for static files are open to browsers. All other requests need the header
`Authorization: Bearer $RENDERER_TOKEN`, because they can reveal correct answers:
`GET /questions`, `POST /variants`, `POST /render`, `POST /page` and `POST /grade`.

It serves one course repository, listens on localhost only, and **does not isolate question code**.
Fix all three before deployment.

## Test results (2026-12-21)

PrairieLearn's unmodified question code, at commit
`40895b7da9`, generates, renders and grades real course questions with no database. A question's
state is plain JSON, so the app can store it and the rendering service can stay stateless.

### Findings

`check.ts` grades a right and a wrong answer for five `pl-abe498` questions (multiple choice,
string, number, checkbox, and custom grading code with an image). All five pass.

`survey.ts` tries to render all 186 questions, with one seed:

| Question kind | Render | Fail |
|---|---|---|
| Graded by PrairieLearn elements | 104 | 4 |
| Manual grading | 1 | 0 |
| External autograder | 23 | 1 |
| Workspace | 0 | 53 |

- Workspace questions fail because there is no workspace to link to. They are out of scope.
- External autograder questions display, but nothing here can grade them.
- The other five fail in question code or content, not in the wrapper: `old/Dataframe5`,
  `old/midterm_3` and `old/midterm_4` hit pandas errors, `old/element/pythonVariable_copy1` hits a
  file encoding error, and `regression/preclass/pareto` has duplicate choices.

Measured on a developer Mac with one Python worker and PrairieLearn compiled:

| | |
|---|---|
| Process start to first response | about 5 s |
| Generate, render or grade, once warm | 12 to 36 ms each |
| Memory (Node plus Python) | roughly 0.9 GB |
| Installed size, untrimmed | 2.3 GB Node packages (including development tools), 0.8 GB Python |

Not tested: AWS Lambda, Linux, concurrent load, dynamically generated files, or course-specific
elements and extensions.

## Before deployment

- PrairieLearn reports worker load to its database and has no off switch. This service sets the
  longest possible interval instead, at the cost of a few logged errors after startup.
- Variants contain the correct answers. Send them only to the app's backend.
- Some questions put everything in the question panel, so their answer panel is empty. Show
  examiners the variant's `true_answer` as well.
- Question code runs with the service's own permissions here. Isolate it before deployment.

## Running it

In a PrairieLearn checkout (needs Node 24+, uv and Graphviz):

```sh
npx pnpm@12 install --frozen-lockfile
export CFLAGS="-I$(brew --prefix graphviz)/include" LDFLAGS="-L$(brew --prefix graphviz)/lib"
uv sync --no-default-groups --compile-bytecode
npx pnpm@12 turbo run build --filter='@prairielearn/prairielearn^...'
cd apps/prairielearn && npx pnpm@12 exec compiled-assets build ./assets ./public/build
```

Then, in this directory:

```sh
export PL_DIR=/path/to/PrairieLearn COURSE_DIR=/path/to/copy/of/course
./run.sh check.ts
WORKERS=4 ./run.sh survey.ts
RENDERER_TOKEN=... ./run.sh server.ts
```

Use a copy of the course, because its question code is executed. To run compiled code, also run
`pnpm exec tsc --build` and `pnpm exec tscp -b` in `apps/prairielearn`, then set `PL_BUILD=dist`.

Start the app with `RENDERER_URL=http://localhost:3456` and the same `RENDERER_TOKEN`. If browsers
reach this service at another address, set `PUBLIC_URL` here and `RENDERER_PUBLIC_URL` in the app.
