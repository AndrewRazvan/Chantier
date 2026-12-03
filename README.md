# Chantier

From "here's what I want done at home" to booked, qualified pros.

Chantier lets Quebec homeowners turn any job around the house (a renovation, a landscaping project, regular house work) into a sequenced, trade-by-trade plan, then book site visits with small contractors. It is a back-end HTTP/JSON service called by a homeowner web app, a contractor dashboard and an AI planning agent.

**Company:** Chantier, SOEN 387 Fall 2026, Section F
**Team:** RawData (4 founders): Mohamad Addasi, Anthony Lim, Mijan Ullah, Andrew Ungureanu

> **Status:** complete for the Dec 3 code freeze, and live on Railway (see Live deployment).

## Features

**For homeowners**
- Describe a job in plain words. The worker turns it into an ordered, trade-by-trade plan, written by an LLM (Groq) or, if that fails, by rule-based templates.
- Search contractors by trade, region and language, and see their open visit slots.
- Book one site visit per task. The booking holds the slot until the contractor answers or the hold runs out.
- Follow every booking and its status.

**For contractors**
- Register a company with its trades, service regions and languages, and change them later.
- Publish visit slots from a week calendar, once or weekly.
- Confirm or decline booking requests, each of which is also emailed to them.

**For the AI planning agent**
- Read-only contractor search, the one operation exposed to it as a tool.

**Under the hood**
- An OpenAPI 3.1 contract for every `/v1` operation, checked against the running service by `npm run conformance`, with two backward-compatible changes (0.3.0 languages, 0.4.0 trades).
- No double booking: the slot is claimed with one conditional `UPDATE`, backed by a partial unique index. `npm run race` reproduces the race and shows it prevented.
- An `Idempotency-Key` on bookings and slot publishing, so a retry replays the original 201.
- RS256 JWTs with refresh tokens, Argon2id passwords, and per-user authorization in the service layer: someone else's resource is a 404.
- Notifications through an outbox. The worker emails through Mailpit with an idempotency key, retries with backoff, dead-letters after six attempts and emails the homeowner other open visits.
- A sweeper that expires unanswered holds, reopens the slot and tells the homeowner.
- Per-user rate limits on creating projects and bookings (`429` with `Retry-After`).
- `/healthz` and `/readyz`, structured JSON logs with a correlation ID, configuration from the environment, and Docker Compose for the whole stack.

## Deadlines

Checkpoint deadlines are firm. Late submissions are not accepted.

| Date | Checkpoint | Weight |
|---|---|---|
| Sept 24 | Proposal and pitch deck (done) | 5% |
| **Nov 12** | **Milestone:** running service over its published contract, domain and data layers, contended resource protected under concurrency, authentication working, short progress demo | 5% |
| Dec 1-3 | Live demo, short presentation, individual oral defense | 10% |
| Dec 3 | Code freeze: GitHub tag named `final` and PDF report | - |

## Tech stack

Node.js 22, TypeScript, Express 5, PostgreSQL 16 (node-pg-migrate), Docker Compose, OpenAPI 3.1 (spec-first, Redocly lint, Swagger UI), Vitest and Supertest, Next.js for the test front end. Mailpit is the local mock messaging provider, with Twilio SendGrid/SMS in sandbox mode. An LLM generates plans: Groq's free tier by default, through any OpenAI-compatible chat API.

## Running it

```sh
cp .env.example .env
docker compose up
```

This starts `api`, `worker`, `postgres` and `mailpit`, runs migrations and seeds demo data, with nothing to install besides Docker. The seed is safe to rerun: it only adds what is missing and tops slots up to 14 days ahead (`npm run seed` does the same against `DATABASE_URL`).

Demo accounts, all with the `DEMO_PASSWORD` from `.env`:

| Account | Role |
|---|---|
| `homeowner@demo.chantier.test` | Homeowner with a planned kitchen project in Laval |
| `other-homeowner@demo.chantier.test` | A second homeowner, for showing cross-user requests refused |
| `plumbing@demo.chantier.test`, `electrical@demo.chantier.test`, ... | One contractor per trade (see `src/tools/seed.ts`), with weekday 17:00 and Saturday 9:00 and 10:30 slots |

For a demo or a video, `npm run demo-data` (with the stack running) gives the demo homeowner three more projects at the same house: a basement half booked, a backyard just started and a bathroom only planned. It goes through the API like the front end, so the worker plans them and the contractors confirm some visits. It is safe to rerun.

Mailpit's inbox is at http://localhost:8025. A booking sends the contractor a message once the worker is up.

To run the test front end at http://localhost:3001, with the API running:

```sh
cd web
npm install
npm run dev
```

Everything goes through the real API (`web/lib/chantier.ts`), proxied under `/api` so the API needs no CORS. Sign in with a demo account: a homeowner describes a job, sees the plan (and whether the AI or a template wrote it), books a visit per task, and follows it under Bookings; a contractor confirms or declines requests and manages a week calendar under Calendar: their visits by status, a click on a free half-hour to publish a one-hour visit (once or weekly), and full keyboard use (arrow keys, Enter).

To check the running service against the contract, with the API running:

```sh
npm run conformance
```

It calls every built operation, validates each response against `openapi/openapi.yaml`, and lists the operations it does not exercise yet. It ends by emptying the homeowner's rate-limit buckets to check the 429. Add checks to `tests/conformance/run.ts` as endpoints land. Each run registers two throwaway accounts. `npm run lint:openapi` only lints the file; it does not test the service.

To run the concurrency demo, with the API running and `.env` in place:

```sh
npm run race
```

It first runs a naive read-then-write booking 50 times at once against a scratch copy of the tables without their indexes, which double-books the slot. It then sends 50 simultaneous `POST /v1/bookings` from 50 homeowners at one slot (one 201, 49 `409 slot_unavailable`), and finally 8 identical requests with one `Idempotency-Key` (one booking, 7 replays). It exits non-zero if any check fails and deletes what it created.

The integration tests need a migrated Postgres:

```sh
TEST_DATABASE_URL=postgres://chantier:change-me-locally@localhost:5433/chantier npm test
```

## Live deployment

The whole stack runs on Railway (project `modest-optimism`, environment `production`):

| Service | URL | What it runs |
|---|---|---|
| `web` | https://web-production-c66adee7.up.railway.app | The Next.js front end. Start here. |
| `Chantier` | https://chantier-production-0db29169.up.railway.app | The API, with Swagger UI at `/docs/` |
| `worker` | none (private) | Plans, notification outbox, hold-expiry sweeper |
| `mailpit` | https://mailpit-production-be65a77d.up.railway.app | The mock inbox, behind a login |
| `Postgres` | none (private) | Railway's managed Postgres |

The demo accounts are the same as locally. Their password (`DEMO_PASSWORD`) and the Mailpit login (`MP_UI_AUTH`) are set as variables on the `Chantier` and `mailpit` services; ask a founder rather than writing them here.

How it is set up, so it can be rebuilt or changed:

- `Chantier` and `worker` build from the root `Dockerfile`; `web` builds from `web/` with Railway's own builder. All three deploy from `main` on every push.
- `Chantier` starts with `node dist/tools/generate-jwt-key.js && npm run migrate && node dist/tools/seed.js && exec node dist/server.js`, the same steps as `docker compose up`, and Railway checks `/readyz` before sending traffic. The key lives in the container, so a redeploy of the API makes a new one and signs everyone out.
- `worker` starts with `node dist/worker/index.js` and plans with the LLM because `LLM_API_KEY` and `LLM_MODEL` are set on it.
- The services talk over Railway's private network: `DATABASE_URL` is `${{Postgres.DATABASE_URL}}`, the worker's `MAILPIT_URL` is `http://${{mailpit.RAILWAY_PRIVATE_DOMAIN}}:8025`, and the front end's `API_ORIGIN` is `http://${{Chantier.RAILWAY_PRIVATE_DOMAIN}}:${{Chantier.PORT}}`. `MP_SEND_API_AUTH_ACCEPT_ANY` lets the worker send without the inbox login.
- This configuration lives in Railway, not in the repo. To populate the live demo homeowner's projects, run `npm run demo-data` with `DEMO_BASE_URL` set to the API's URL and `DEMO_PASSWORD` to the live password.

## Layout

The layers are graded, so keep them in separate modules.

```
openapi/       The contract. Change this first.
migrations/    Ordered node-pg-migrate migrations
src/interface/ HTTP handlers. They only translate requests and responses.
src/domain/    Business rules and per-user authorization
src/data/      SQL and repositories
src/worker/    Outbox sender, plan generator, hold-expiry sweeper
tests/         Race, IDOR, idempotency, conformance
scripts/       Race demo and demo data
web/           Next.js test front end
docs/ai-log.md Running AI collaboration log
```

## The contract

All paths are under `/v1`. Errors use `application/problem+json` with a stable `code`.

| Operation | Caller | Purpose |
|---|---|---|
| `POST /projects` | Homeowner | Create a project from free text. Returns 202; the plan is generated asynchronously. |
| `GET /projects/{id}` | Owner | Plan status (`pending`, `ready`, `failed`) and ordered tasks with trades |
| `GET /contractors?trade=&region=` | Public, AI agent | Search. The only operation exposed to the agent as a tool. |
| `GET /contractors/{id}/slots?from=&to=` | Public | Open site-visit slots in a date range |
| `POST /contractors/me/slots` | Contractor | Publish availability. Requires `Idempotency-Key`. |
| `POST /bookings` | Homeowner | Reserve one slot for one task. Requires `Idempotency-Key`. |
| `POST /bookings/{id}/confirm`, `/decline` | Slot owner | Accept or refuse a pending booking. Declining releases the slot. |

`POST /bookings` errors: `409 slot_unavailable`, `409 idempotency_key_reused`, `422 validation_error`, `401`, `404` (not found or not owned), `429 rate_limited`. A retry with the same key and body returns the original 201.

**Backward-compatible changes.** The required one is contract 0.3.0: an optional `languages` array on contractor responses and the contractor profile, and an optional `?language=` search filter, in migration `010_contractor_languages`. Codes are ISO 639-1 (`fr`, `en`), checked by pattern rather than a list, so another language never needs a contract change. The test front end offers a short sample in its forms (`LANGUAGES` in `web/lib/catalog.ts`: French and English, plus Spanish, Arabic, Chinese, Portuguese and Italian, four of which the seed contractors speak); that list is a front-end convenience, not a rule, and the API takes any code. Nothing a 0.2.0 client relies on changes: its requests are accepted as before (registration without `languages`, search without `language`), it gets the same contractors in the same order, and the only difference is a response field it ignores, which the contract's evolution rule already requires. Existing rows get an empty list ("not stated"), and inserts that leave the column out still work. `tests/contractors.integration.test.ts` checks a 0.2.0-style search against the old fields, and the seed fills in languages only where none were set.

Contract 0.4.0 lets a contractor offer several trades, as the proposal described ("set their trades and service regions"). `trade` stays, as the main trade; an optional `trades` list (main trade first) is added to contractor responses and the profile, and the new `PATCH /v1/contractors/me` changes trades, regions and languages. Migration `011_contractor_other_trades` keeps the other trades in their own column, empty by default, so old rows and inserts are untouched. Search by `trade` and the booking check accept any of a contractor's trades. The one visible difference for an old client is that a trade search can now return a contractor whose main `trade` is another; a one-trade contractor, the only kind before 0.4.0, is found exactly as before. `PATCH` sets values rather than adding anything, so it needs no `Idempotency-Key`, and its single `UPDATE` locks the row first, so two changes sent at once apply one after the other.

## Core design

**Contended resource: a contractor's visit slot.**
- Claim the slot with one statement: `UPDATE slots SET status='held' ... WHERE id=$1 AND status='open' RETURNING id`. One row back means create the booking; zero rows means 409. Never read, check and then write.
- A partial unique index on `bookings(slot_id) WHERE status IN ('pending_confirmation','confirmed')` is the backstop.
- The idempotency row (caller, key, request hash, stored response) is written in the same transaction as the booking.
- Confirm, decline and expire are all conditional, so only one can win.
- The idempotency key is inserted first, under the primary key `(caller_id, key)`. A duplicate sent while the first is running waits on that key, then replays the stored 201. Only successes are stored: a failure rolls back with the key, so the same key can be retried.
- A hold lasts 24 hours or until the slot starts, whichever is sooner.
- Why this control: the claim is optimistic in style, a compare-and-set on `status` that needs no version column and no retry loop, because a loser has nothing to retry (the slot is gone, so 409). Postgres's row lock serialises the writers for the length of one statement, and under READ COMMITTED a waiting `UPDATE` re-checks `status = 'open'` against the winner's committed row. A pessimistic `SELECT ... FOR UPDATE` would also be correct but holds the lock across the whole read-check-write span. The race script and `tests/bookings.integration.test.ts` show the naive version double-booking and the claim refusing 49 of 50.

**Foreign integration: contractor notification.** The transaction that claims the slot also inserts an outbox row (`006_notification_outbox`). The worker sends it through Mailpit with the row's `Idempotency-Key` on every attempt, because Mailpit will not dedupe. It retries with exponential backoff and jitter, six attempts in all. A worker claims a due row with `FOR UPDATE SKIP LOCKED` and leases it before the send, so two workers do not deliver the same notice. If delivery ultimately fails, the row is marked `dead` for a person to review and the homeowner is emailed other open visits in the region. The booking stays `pending_confirmation` and the slot stays `held` until the hold runs out.

**Hold expiry (compensation).** On every tick the worker's sweeper (`src/domain/hold-expiry-service.ts`) takes the oldest pending booking whose `hold_expires_at` has passed and, in one transaction, sets it to `expired`, moves its slot from `held` back to `open`, marks the booking's undelivered notices `dead` for a person (a notice that never arrived before the hold ran out is what the dead letter is for), and queues a `hold_expired` email to the homeowner with other open visits (migration `008_hold_expired_notice`). A crash halfway rolls everything back and the next tick retries. The booking is picked with `FOR UPDATE SKIP LOCKED` and expired only from `pending_confirmation`, so two sweepers never expire the same hold, and a confirm racing the sweeper is settled by the row lock: exactly one wins (`tests/hold-expiry.integration.test.ts` races them). An expired booking leaves the partial unique indexes, so the slot and the task can be booked again.

**Projects and plans.** `POST /v1/projects` stores the project as `pending` and answers 202 without waiting. The worker leases one pending project at a time: a single `UPDATE ... SET plan_claimed_until` picks it with `FOR UPDATE SKIP LOCKED` and commits (migration `009_project_plan_lease`). It then plans with no transaction open, so a model call that takes seconds holds no row lock and no database connection. Other workers skip a project whose lease is live; if the worker crashes, the lease runs out after 2 minutes and another worker plans it. The plan is saved in one transaction whose conditional `UPDATE ... WHERE plan_status = 'pending'` runs first, so if two workers do get there, only one writes tasks. The fallback plan comes from keyword templates (`templatePlan` in `src/domain/plan-service.ts`; kitchen, bathroom, yard, move-out, basement, painting). A description that the model and the templates both refuse is `failed` rather than given a made-up plan. Projects are read only by their owner: the owner id is in every query, and anyone else's project is a 404.

**Slots.** A contractor publishes on their own calendar only: the contractor row is looked up from the token's user id inside the `INSERT`, never from the body. Publishing takes an `Idempotency-Key` through the same table and code as bookings (`src/data/idempotency.ts`); the request hash includes the operation, so a key used for a booking cannot replay as a slot. `UNIQUE (contractor_id, starts_at)` turns two publishes of the same time into one 201 and one `409 slot_exists`. The public list shows only `open` slots; a contractor's own list shows every status.

**LLM plan.** `src/worker/llm-planner.ts` calls any OpenAI-compatible chat completions API in JSON mode; Groq's free tier is the default, and OpenRouter, DeepSeek, Ollama or OpenAI only need different `LLM_BASE_URL` and `LLM_MODEL` values. It sends only the project description, never the address or an email. The call has a timeout (`LLM_TIMEOUT_MS`, default 10 s) and up to three attempts with backoff on timeouts, dropped connections, 429 and 5xx; a 429 asking for more than 5 s, or a 4xx such as a bad key, is not retried. The reply is untrusted: `validateLlmPlan` accepts only `{ "tasks": [{ "title", "trade" }] }` with 1 to 8 tasks, short one-line titles and trades from the catalog, and rejects anything else whole. The prompt tells the model to treat the description as data, but the validation is what limits a prompt injection: the worst outcome is a wrong but valid plan. If the call fails or the plan is rejected, the worker logs why (never the key, the description or the model's text), uses the template plan and sets `plan_source: "template"`. With no `LLM_API_KEY` the worker uses templates only.

**Auth.** Argon2id passwords, 15-minute RS256 JWTs and refresh tokens. Verify signature, `iss`, `aud` and `exp`; pin the algorithm to RS256; publish public keys with a `kid`. Roles are `homeowner` and `contractor`. A non-owned resource returns 404, not 403. The AI agent only gets the read-only search tool. At most `UV_THREADPOOL_SIZE - 1` Argon2 operations run at once (`src/domain/auth-service.ts`): hashing shares libuv's thread pool with the DNS lookup and SCRAM handshake of a new database connection, and a burst of sign-ups used to queue those past the pool's 2 s connection timeout (10 of 200 simultaneous registrations failed; now 300 succeed).

**Stability.** Per-user token buckets backed by Postgres (`rate_limit_buckets`, migration 007) on `POST /projects` and `POST /bookings`, returning `429 rate_limited` with `Retry-After`. Limits come from `RATE_LIMIT_PROJECTS_PER_MINUTE` (default 5) and `RATE_LIMIT_BOOKINGS_PER_MINUTE` (default 10); each is also the burst. The bucket is keyed by the user id from the verified token, and the middleware runs after authentication, so an anonymous request spends nothing. One `INSERT ... ON CONFLICT DO UPDATE ... WHERE tokens >= 1` refills and spends in a single statement, so concurrent requests queue on the row lock and cannot overspend (`tests/rate-limit.integration.test.ts` sends 30 at a burst of 10). Keeping the state in Postgres means every API instance shares the limit and a restart does not reset it.

**Schema.** See the [schema diagram](docs/schema.png) for the tables, their relationships and the rules the database enforces.

**Migrations.** `001_initial_schema`, `002_contractors`, `003_projects_slots_bookings`, `004_idempotency_keys`, `006_notification_outbox`, `007_rate_limit_buckets`, `008_hold_expired_notice`, `009_project_plan_lease`, `010_contractor_languages`, `011_contractor_other_trades`, then new numbered migrations for anything else. There is no `005`: the languages change was planned as `005` but written after 006 to 009 had been applied, and node-pg-migrate refuses a database that ran a later migration before an earlier one, so it became `010`.

## Open fixes to the proposal

These are gaps found while reviewing the proposal against the course brief. Resolve each one in the contract or schema and tick it off.

**Bugs in the design**
- [x] `hold_expires_at` is set on `slots`, but confirm checks it alongside a `bookings` status. Proposed: keep it on the booking, and have confirm, decline and expire each update booking and slot in one transaction.
- [x] Fifty requests from one user would hit the rate limiter. The race test and script use 50 homeowners, each with their own project and task.
- [x] Overlapping requests with the same idempotency key. The key is inserted first under the primary key `(caller_id, key)`, so the second request waits and replays. A 409 is not stored; only successes are.
- [x] Holds can outlast a slot that starts within 24 hours. Holds expire at `min(now + 24h, startsAt)`.
- [x] One task can hold live bookings on several slots. Decided: not allowed, enforced by a partial unique index on `task_id`.

**Missing from the contract**
- [x] `GET /bookings/{id}` (the `Location` header points to it) and a way for contractors to list pending bookings. In the contract as `GET /bookings/{id}` and `GET /bookings?status=pending_confirmation`.
- [x] Address and region on projects
- [x] Set contractor trades and regions: `PATCH /v1/contractors/me` (contract 0.4.0)
- [ ] Delete or move a slot. Not built for the freeze: a published slot stays until it passes, and a contractor turns down a request by declining the booking. Listed as a limitation in the report.

**Required by the course brief, absent from the proposal**
- [x] Conformance check of the running service against the OpenAPI file (linting is not enough): `npm run conformance`
- [x] A naive read-then-write version that reproduces the double-booking, shown next to the fix: `npm run race`
- [x] Written justification of optimistic vs. pessimistic control, under Core design
- [x] Per-user authorization owned by the service layer, which passes the caller into scoped repository queries (projects, slots and bookings)
- [x] Liveness and readiness checks; structured logs with a correlation ID
- [x] Idempotency key on the foreign call (Mailpit will not dedupe)
- [x] One error handler: never crash, never leak a stack trace, including on malformed JSON

**Decided:** hold-then-confirm. A booking holds the slot until the contractor confirms or declines it, or the hold expires (see Hold expiry).

## Roadmap

**Before the Nov 12 milestone**
- [x] Finalize the OpenAPI contract
- [x] Repo scaffold, Docker Compose, migrations, seed data, health checks, logging
- [x] Auth: RS256 tokens, roles, error model
- [x] Projects, contractors, slots, conformance check
- [x] `POST /bookings`, confirm/decline, idempotency, race script, IDOR tests

**Before the Dec 3 freeze**
- [x] Outbox and notification worker: retries, dead letter, homeowner alternatives
- [x] Hold-expiry compensation (expire the booking, release the slot, notify the homeowner)
- [x] LLM plan worker with template fallback
- [x] Rate limiting
- [x] The `languages` change (migration 010, contract 0.3.0)
- [x] Next.js test front end
- [ ] Demo: full workflow, foreign integration succeeding, one failure handled (provider killed mid-demo), forged token rejected, race script
- [ ] Two or three presentation slides; 5-7 page PDF report; `final` tag

## Who owns what

Every founder must still be able to explain and change any part of the service.

| Founder | Milestone (Nov 12) | Final (Dec 3) |
|---|---|---|
| Andrew Ungureanu | Repo scaffold, Docker Compose, schema migration 001, error handler, health checks, correlation-ID logs, auth, cross-user (IDOR) tests | Rate limiting, hold expiry and compensation, forged-token demo, security self-review, demo run-through, report assembly |
| Mohamad Addasi | OpenAPI contract, conformance check, contractor search | LLM plan worker with template fallback, `languages` change (migration 010) |
| Anthony Lim | Projects and tasks, slot publishing and listing, seed data | Next.js test front end |
| Mijan Ullah | `POST /bookings`, confirm/decline, idempotency (migration 004), race script | Outbox worker, retries, notification failure handling |

Each founder writes the report section for their own area and adds their own AI log examples.

## Working rules (founders and AI assistants)

### Commits
- Every founder must have commits under their **own GitHub account**. The history is graded evidence of who did what, so never land a teammate's work under another account.
- Make **many small commits**, each covering one concern. Never one big upload.
- Message format: `type(scope): summary`, for example `feat(bookings): claim slot with conditional update`. Types: `feat`, `fix`, `test`, `docs`, `chore`, `refactor`.
- Work on a branch and merge to `main` through a pull request.
- AI assistants commit or push only when a founder asks.
- Never commit secrets, `.env` files, keys, database URLs, `node_modules` or build output.
- Keep the `.gitignore` accurate. Only `.env.example`, with no real values, is committed.

### Code
- Write the contract first: update `openapi/` before changing the behaviour it describes.
- Handlers only translate. Business rules and authorization live in `src/domain/`, and SQL lives in `src/data/`.
- Every query on user-owned data is scoped to the caller.
- Configuration comes from environment variables. No debug mode in the production run configuration.
- Every state-changing operation a client may retry takes an `Idempotency-Key`.

### Check most carefully
AI output in these areas is often plausible and subtly wrong. Write the test before trusting the code, and verify against the course material and official specs.
- Slot claim transaction (read-then-write looks correct and is exactly the race)
- Idempotency table: key scope, request hash, same transaction
- Ownership filters on every query
- JWT verification options: algorithm pinning, audience

### Oral defense
Each founder can be pointed at any code and asked to explain it and change it live. This gates the whole project mark, and code you cannot explain earns no credit. Don't merge what you don't understand. AI assistants should keep changes small and explain concurrency, idempotency and auth code as they write it.

### AI collaboration log
The report needs 3-5 examples: the prompt, what the AI produced, what you changed and why, focused on where it was wrong, incomplete or insecure. Add real cases to `docs/ai-log.md` when they happen.
