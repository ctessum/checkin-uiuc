# AWS test site: plan

Status: proposal, 2026-12-21. **Nothing has been created in AWS.**

**Goal:** a private HTTPS site for a mock exam on real phones, with made-up students only. The same
setup should later serve the pilot, and cost almost nothing while idle.

## Design

```
Phone ── HTTPS ──┬── App (Lambda) ──────── Aurora Serverless v2 (Postgres), pauses when idle
                 │        │
                 └── Renderer (Lambda) ─── PrairieLearn code + a copy of the course repository
```

| Part | Choice | Why |
|---|---|---|
| App | Lambda container, about 0.5 GB memory, with a function URL | Scales to zero. The address has HTTPS, which phone cameras need |
| Renderer | Lambda container, about 3 GB memory, with its own function URL | Runs question code away from the database, with no AWS permissions |
| Database | Aurora Serverless v2, 0 to 2 capacity units, private network only | Pauses after 5 idle minutes. Same Postgres that the tests use |
| Network | Dual-stack private subnets with an egress-only gateway | Lets the app reach the renderer without a NAT gateway, which would bill every hour |
| Setup | AWS CDK in TypeScript, in `infra/` | One command creates, updates or removes everything |
| Region | us-east-2 (Ohio) | Already the default on the development computer |

A campus web address and login replace the function URL and test login for the pilot.

## Cost

List prices for us-east-2 on 2026-12-21, before any university discount:

| Item | Price | Test site |
|---|---|---|
| Database, awake | $0.12 per unit-hour; 0.5 to 2 units | $0.06 to $0.24 per hour awake |
| Database, storage | $0.10 per GB-month | about $0.10 a month |
| Lambda (ARM) | $0.0000133 per GB-second | cents, likely within the free tier |
| Container images | $0.10 per GB-month | under $1 a month |
| Database password in Secrets Manager | $0.40 a month | $0.40 a month |

- **Idle:** about $1 to $2 a month.
- **One exam day:** under $2, with the database awake for 8 hours.
- **Later, in daily use by a class:** about $30 to $60 a month if the database is awake 16 hours a
  day. Spaced repetition would do this.

These are estimates. A $20 monthly budget alert goes in first. Alerts do not stop spending, so
Lambda concurrency and database size are also capped.

## Waiting for a cold start

After a quiet period, the first person waits for the database to wake: typically 15 seconds, and 30
or more after a day of not being used. The renderer adds its own start, about 5 seconds on a
Mac and unknown on Lambda. The app must show "Starting up" instead of an error. For exams, a "Get
ready" button wakes everything beforehand.

## Work before the first deployment

1. Build both containers and run them on this computer. This is the first test of the renderer on Linux.
2. Bundle the app for Lambda. Start gracefully while the database wakes. Close idle connections from
   the database side, because one open connection stops it from pausing.
3. **Add a test login.** Development login lets anyone be anyone, so it stays limited to `localhost`.
   Instead, each made-up person gets a secret link that can be revoked, and the site shows a "Test
   site" banner. Test logins and campus login can never be on together.
4. Write `infra/`, and review the list of changes before applying it.

## Checks after deployment

- Renderer cold start and memory use. If it takes over 10 seconds, trim the container, then consider
  one warm copy during exams.
- The database actually pauses, and the app recovers when it wakes.
- The app reaches the renderer over IPv6. If not, use a private endpoint (hourly charge).
- Question code cannot reach the database.
- A mock exam on at least one iPhone and one Android phone, including camera, lost connection,
  VoiceOver and TalkBack.
- The actual bill after one week.

## Security

- **Made-up people only** until the site is in a university AWS account with campus login and the
  required review.
- The database has no public address. Its password is in Secrets Manager.
- The renderer accepts only the app's token, except for static question files. Question code can read
  that token, so only trusted instructors' repositories may be used.
- Course files that PrairieLearn normally shows to students are readable by anyone who has their
  address. The pilot design must decide whether that is acceptable.

## University account

Real student data needs a university AWS account. Campus classes student records as "Sensitive",
which must be [declared in the request](https://answers.illinois.edu/63359). The
[request form](https://go.illinois.edu/awsrequest) asks for the owner, IT contacts, a business office
contact, a CFOP number and the data classification. University accounts get an
[11% discount](https://answers.illinois.edu/57965). Questions go to aws-support@illinois.edu, and
security requirements to securitysupport@illinois.edu.

## Removing it

`cdk destroy` removes the site and its test database. The pilot's database will instead be protected
from deletion and backed up.
