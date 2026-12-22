# checkin-uiuc

Oral exams, student requests and spaced repetition for UIUC courses, using PrairieLearn questions.
Not usable yet: see [PLAN.md](PLAN.md) for the design and
[spikes/pl-render](spikes/pl-render/README.md) for the first technical test.

## License

Copyright (C) 2026 Christopher Tessum

This program is free software: you can redistribute it and/or modify it under the terms of the
GNU Affero General Public License as published by the Free Software Foundation, either version 3
of the License, or (at your option) any later version. See [LICENSE](LICENSE).

## Development

Needs Node 24 or later. No database setup: development uses Postgres embedded in the server process.

```sh
npm install
npm run dev     # then open http://localhost:5173
npm run check   # types, tests and build
```

Development login lets you be any of the made-up people. It only starts on `localhost`. Delete `.data/` to start over.

After changing `src/server/schema.ts`, run `npm run db:generate` and commit the new file in `migrations/`.

To run the tests against a real Postgres, set `TEST_DATABASE_URL`. **The tests delete everything in that database.**

| Setting | Meaning |
|---|---|
| `DATABASE_URL` | Postgres address. Required unless `DEV_LOGIN=1`. Run `npm run migrate` before starting |
| `APP_ORIGIN` | Address people use, such as `https://checkin.example.edu` |
| `HOST`, `PORT` | Where the server listens. Default `127.0.0.1:3000` |
| `DEV_LOGIN` | `1` turns on development login. Refused outside `localhost` or in production |
