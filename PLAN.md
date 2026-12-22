# checkin-uiuc: design plan

Status: draft, 2026-12-21. PrairieLearn (PL) findings are from upstream `master` at `40895b7da9`.

## Decisions

| Topic | Decision |
|---|---|
| Users | Several instructors, with TAs, at UIUC |
| Relationship to PL | Standalone app that uses PL questions, designed for closer integration later |
| Question rendering | PL-derived rendering service behind an HTTP API |
| PL data | PL's MCP server (`/pl/mcp`, OAuth) and its v1 REST API, behind one adapter |
| Rosters | Read from PL |
| Grades | The app is the system of record for its own scores and sends them one way to Canvas. It does not calculate course grades |
| Stack | TypeScript throughout |
| License | AGPL-3.0, to match PL |
| Client | Installable web app; native wrapper possible later |
| Hosting | AWS, scaling to zero when idle |
| Module order | Oral exams first; no fixed pilot date |
| Oral exam scoring | Rubric per question |
| Oral exam student view | Scores after release. Not included: question on the student's phone, rubric feedback, sign-up slots |
| Spaced repetition | Answers count until the end of the day; notifications are only reminders |
| Absence documents | All accepted, including medical |
| Blockchain / zk-SNARKs | Not included |

## What PrairieLearn supports today

| Need | Status | Consequence |
|---|---|---|
| Read assessments and scores | Available: v1 REST API and MCP | Usable now |
| Read roster with name, NetID and UIN | MCP: open PR #16797. The v1 gradebook is a possible interim source | Verify that it includes every enrolled student; otherwise import CSV |
| Push a grade | MCP: draft PR #16799 (`grade_instance_question`); requires a student submission, and PL will not relax this | Send grades to Canvas instead. See "Grades" |
| Read and set rubrics | MCP: draft PR #16798 | Keep rubrics in our app at first, in a compatible shape |
| Extend one assessment's due date | No MCP tool found | The existing "publishing extension" tools extend access to the whole course instance, not a homework deadline |
| Change the time limit on a started assessment | MCP: `set_assessment_instance_time_limit` | Usable for that narrow case |
| Render a question | No API | Needs the rendering service |

MCP constraints:

- It is an enterprise feature behind the `mcp-server` flag. PL is expected to enable it for the first course; other instructors' courses need enabling too.
- It acts as the instructor who approved it. That approval lasts at most 90 days, or 30 days unused.
- Writes are limited to 30 per minute per user, so bulk writes must be queued.
- Its code is under `src/ee/`, which has a separate license. Call it over the network; never copy it here.

### Grades

The app keeps the detailed scores: rubric items, daily answers, overrides and history. Each oral exam or spaced-repetition assignment produces one score per student, which is sent to one Canvas assignment. Weights, drops and final grades stay in Canvas.

- **First version:** export a CSV in Canvas's gradebook import format.
- **Later:** post scores automatically, through LTI 1.3 grade services or the Canvas API. Either is expected to need campus approval. Neither should require a student submission; confirm on a test course.
- Sync is one way, sends only released scores, and can be repeated safely. If a score was changed in Canvas, warn the instructor instead of overwriting it.
- **PL alternative:** the student submits a one-time "check-in" question in PL, which gives PL a submission to grade. This is only worthwhile for courses that keep final grades in PL, and it depends on PR #16799 being merged.

## Architecture

```
Web app (React) ── API (TypeScript) ──┬── Postgres
                                      ├── File storage
                                      ├── Rendering service (PL-derived) ── course question repos
                                      ├── PL adapter ── PL MCP / v1 REST / CSV
                                      └── Grade export ── Canvas (CSV, later automatic)
```

- **App:** React, tRPC, Zod and Postgres, all of which PL also uses.
- **Hosting: AWS.** Lambda containers, Aurora Serverless v2 with auto-pause, S3, SQS and EventBridge Scheduler. Nothing may poll the database, or it will never pause. The first request after an idle period will be slow, so instructors open the exam page a minute early or a schedule wakes the system.
- **Login:** campus Microsoft Entra ID (OIDC), subject to Technology Services approval. Development uses a fake login that cannot be enabled in production.
- **PL adapter:** one interface (`getRoster`, `getAssessments`, `grantExtension`) with MCP, REST and CSV implementations. Unsupported operations become a to-do item for the instructor and are never reported as done.
- **Identifiers:** store PL's course, course instance, question (`qid`) and user (`uid`) identifiers from the start.
- **Audit log:** append-only record of scores, releases, request decisions and file access.

### Rendering service

**Tested 2026-12-21: this works without PL's database or changes to its code.** See [the test](spikes/pl-render/README.md). Starting takes about 5 seconds on a developer Mac; Lambda is not yet tested.

PL's `freeform.ts` exports `generate`, `prepare`, `render`, `parse` and `grade`, but imports PL's config, cache, course-model and Python-worker code. The service wraps these in a small API:

- `POST /variants`: question + seed → variant
- `POST /render`: variant + panel → HTML and asset URLs
- `POST /grade`: variant + submission → score and feedback

It pins a PL version and keeps local changes small. Question code is executable, so the service gets no access to the app database or its secrets. Render PL's HTML in a sandboxed frame on a separate origin.

Not supported at first: workspaces and external autograders. Some `pl-abe498` questions use these.

## Module 1: Oral exams

1. The instructor creates an exam from PL questions grouped into topics, and sets how many to draw from each. Each question gets rubric items with points.
2. The student shows a QR code containing a signed, single-use token that expires in about 30 seconds.
3. The examiner scans it, photographs the i-card, or searches by name. For cards, the app reads the UIN and matches it to the roster. The examiner confirms the person, and the photo is discarded.
4. The app draws questions with a saved seed. The examiner sees the question, the answer panel and the rubric. Redraws require a reason.
5. The examiner ticks rubric items, adds private notes and finishes. Unsaved scores survive a dropped connection.
6. The instructor reviews and releases scores. Students see scores only.
7. Released scores go to Canvas.

Main tables: `course`, `enrollment`, `exam`, `exam_topic`, `exam_question`, `rubric_item`, `exam_session`, `session_question`, `applied_rubric_item`, `audit_event`.

A QR code does not prove identity, because it can be relayed live. The examiner's visual check does that.

## Module 2: Student requests

- Types: extension, excused absence, homework question, regrade, other. Instructors configure the fields and the answer options for each.
- Staff inbox with filters, assignment to a TA, bulk replies and full history.
- Approving an extension calls `grantExtension`. Until PL offers a per-assessment tool, this creates an instructor to-do item with a link to the PL page.
- **Documents:** medical files are visible to instructors only by default, not TAs. Files are encrypted, malware-scanned, served through short-lived links, access-logged and deleted automatically after a set period. Confirm the retention period and whether the campus allows this storage before launch.

## Module 3: Spaced repetition

- Each day a student gets a set number of PL questions, answerable until the end of that day in the course's time zone.
- Questions answered incorrectly return sooner; the rest return at growing intervals.
- Grade: a day counts when at least M of its K questions are correct. The grade is counted days divided by required days, with some free missed days.
- Reminders use web push with email as a fallback. Students choose their hours. iPhone users must add the app to their home screen to get push.
- Visual puzzles use PL's existing interactive elements where possible.

## Roadmap

Each phase ends with something that can be demonstrated.

| Phase | Work | Done when |
|---|---|---|
| 0. Unknowns | ~~Render and grade 5 real `pl-abe498` questions outside PL~~ (done); test cold starts on Lambda; connect to PL's MCP server; import a test CSV into Canvas; request campus login and Canvas integration; ~~change the license~~ (done) | Each has a yes/no answer and a chosen fallback |
| 1. Foundation | ~~App skeleton, database, dev login, roles, roster import, audit log~~ (done); deployment | A TA and a student see different views of a course |
| 2. Oral exams | Exam setup, check-in, scoring, release, CSV export | A mock exam runs start to finish on phones |
| 3. Pilot | Campus login, accessibility and security review, small real exam | One course uses it |
| 4. Requests | Forms, inbox, documents, extension to-dos | One course handles its extensions here |
| 5. Spaced repetition | Scheduling, reminders, grading | A two-week trial runs with volunteers |
| Ongoing | Automatic Canvas sync once approved; replace extension to-dos with MCP tools as PL releases them | |

## Risks

| Risk | Response |
|---|---|
| PL's renderer starts too slowly on Lambda | Separation is proven; test startup there in phase 0. Fallbacks: start it on a schedule before exams, or keep one small server running |
| PL's MCP tools change, or are not enabled for UIUC courses | Adapter plus CSV fallback; contact the PL developers early |
| Campus login or data approval is slow | Request in phase 0; use no real student data until approved |
| Card reading is unreliable | QR and name search always work |

## Open questions

1. Does the campus Canvas review (vendor risk, accessibility and FERPA; 3 to 6 months by its own estimate) apply to a tool built by faculty? Until then, use CSV export.
2. Does the i-card show the UIN in a form a phone camera can read reliably?
3. Will campus identity staff register an OpenID Connect login for a faculty-built app on AWS, or must it use SAML? Is a risk assessment needed?
4. Which campus rules apply to storing medical documents, and for how long may they be kept?
