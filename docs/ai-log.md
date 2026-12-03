# AI collaboration log

Real cases where an AI assistant's output was wrong, incomplete or unsafe, and what we changed. The report picks 3-5 of these. Newest first. Each entry names the founder who caught it. Prompts are summarized, not quoted.

## How we checked the assistant's work

We treated every answer as a draft to check, not a result. Andrew Ungureanu worked this way throughout:

- **Is it complete?** At the start and end of each session he had the assistant list what was finished and what was left, against the course brief and our proposal, and did not take "done" at face value. Several entries below came from that habit: the proposal promised several trades per contractor, and the front end only looked finished.
- **Does it work when I use it?** He ran the app himself as a homeowner and as a contractor after each change, rather than relying on the assistant's summary or its tests. That is how the made-up contractor, the fake plans and the booking dead end were found.
- **Does it make sense?** He questioned design choices until the reasoning held up, and changed them when it did not. Examples: whether booking should follow the plan's order (he pushed back twice and asked what the proposal said; we kept the order on the plan and documented that visits are estimates, so they can happen in any order), why the front end offers seven languages when the API takes any code, why regions are a fixed list, and how a contractor replies when the demo emails are fake.
- **Can I explain it?** When the assistant moved too fast or gave labels instead of substance (an early task split that did not describe the product), he had it slow down and walk through the real workflow before building on it.

## Contractors could only have one trade (Andrew Ungureanu, Nov 25)

**Prompt.** While testing the contractor side, I asked whether a contractor could offer several trades, such as painting and demolition.

**What it produced.** Registration, search and the booking check had all been built around one `trade` per contractor. A company that paints and demolishes needed two accounts.

**What was wrong.** Our proposal says contractors "set their trades and service regions". The gap had passed every test, because the tests were written from the same one-trade design. I only found it by comparing the app with what we had promised.

**What we changed.** Contract 0.4.0, additive only: `trade` stays as the main trade, an optional `trades` list is added, and the new `PATCH /v1/contractors/me` changes trades, regions and languages. Migration `011` keeps the other trades in their own column, so old rows and inserts are untouched. Search and the booking check accept any of a contractor's trades. Tests cover search by a second trade, booking a contractor for a task in their second trade, and an old client that still sees the same results.

## Booking a visit led to a dead end (Andrew Ungureanu, Nov 25)

**Prompt.** I booked several steps of a plan in the front end and asked whether the flow made sense.

**What it produced.** After each booking the app went to the Bookings list, so booking the next step meant navigating back to Projects and reopening the plan. The list also mixed visits from every project together.

**What was wrong.** Each page worked alone, but the workflow did not. Booking a whole plan took several detours per step. My screenshot of it also still showed visits at 7:00 a.m., from the seed bug below.

**What we changed.** After booking, the app returns to the plan with a confirmation, shows progress ("2 of 5 steps booked") and highlights the next step to book. The Bookings page is grouped by project, with a link back to each plan.

## The front end's plans were fake (Andrew Ungureanu, Nov 24)

**Prompt.** After connecting the worker to Groq, I asked whether the plans in the web app were now written by the AI.

**What it produced.** They were not. The test front end built on Nov 8 made its plans in the browser: `web/lib/sample-data.ts` waited 1.5 seconds and picked steps from a keyword list. Nothing reached the API, the worker or Groq. It looked finished, and it had never been pointed out.

**What was wrong.** A front end meant to test the service was not testing it. Wiring it to the API then exposed a second bug: the request helper in `web/lib/api.ts` rebuilt the headers and dropped any the caller passed. A booking from the web app would have gone out without its `Idempotency-Key`, which the contract requires, and been refused with a 422.

**What we changed.** `web/lib/chantier.ts` replaced the sample data, so every screen goes through the real API, and the plan shows whether the AI or a template wrote it. The helper keeps the caller's headers, and bookings and new slots send an `Idempotency-Key`. The full flow was then run through the web app: sign in, Groq plan, search, book, contractor confirms.

## Demo slots were 10 hours early (Andrew Ungureanu, Nov 24)

**Prompt.** I asked for a week calendar on the contractor page instead of typing in visit dates.

**What it produced.** The calendar showed the seeded visits at 7:00 instead of 17:00. The seed query, written earlier by the assistant, added the time of day to the output of `generate_series`, then applied `AT TIME ZONE`.

**What was wrong.** `generate_series` over dates returns `timestamptz` values at UTC midnight. `AT TIME ZONE` then converted the result from Montréal time to UTC instead of the reverse, so every slot landed 10 hours early. The seed had always done this. Its own description said "17:00", and nobody had looked at the times on a screen before.

**What we changed.** The query casts to `day::date` before adding the time, so `AT TIME ZONE` reads a local wall-clock time. Running the old and new expressions side by side gave 7:00 and 17:00, and the comment in `src/data/seed.ts` explains the cast.

## Password hashing starved the database pool (Andrew Ungureanu, Nov 24)

**Prompt.** Finish rate limiting and run the race demo against the full stack before calling the work done.

**What it produced.** The race script, which registers 50 homeowners at once, got 9 database connection timeouts on its first run. The sign-up code the assistant wrote on Nov 8 hashed every password with Argon2 as soon as the request arrived.

**What was wrong.** Argon2 runs on Node's libuv thread pool, and so do the DNS lookup and the SCRAM password handshake of a new Postgres connection. A burst of sign-ups queued those connection steps behind the hashes, past the pool's 2 s timeout. In a load test, 7 of 150 and 10 of 200 simultaneous registrations failed with a 500. Every unit test passed, because none of them sent a burst.

**What we changed.** At most `UV_THREADPOOL_SIZE - 1` hashes run at once (`src/domain/auth-service.ts`), so one thread is always free for connections. 150, 200 and 300 simultaneous registrations all succeed, with no change in median latency. `tests/concurrency-limit.test.ts` covers the limiter.

## Mailpit rejected the idempotency header (Mijan Ullah, Nov 22)

**Prompt.** Send the contractor notice through the Mailpit container, and put the outbox idempotency key on that call because Mailpit will not dedupe.

**What it produced.** A client that posted `Headers` as a map of string arrays, which is how a lot of mail APIs are typed. Its unit test checked for that shape and passed.

**What was wrong.** Mailpit 1.27 (the image in Compose) decodes `Headers` as `map[string]string`. The array value was a 400, `json: cannot unmarshal array into Go struct field .Headers of type string`, and the message was never stored. Every retry would have failed the same way, so a booking would dead-letter even with Mailpit healthy.

**What we changed.** Header values are strings. A live `POST /api/v1/send` then showed `Idempotency-Key` and `Message-ID` on the stored raw message. The unit test expects the string form.

## A crashed last attempt would poison the outbox (Mijan Ullah, Nov 22)

**Prompt.** Same task: six attempts, then mark the notice dead.

**What it produced.** The claim did `attempts = attempts + 1`, and the migration checked `attempts <= 6`. The happy-path test, which dies only after the dead-letter update, passed.

**What was wrong.** If the worker counted the sixth attempt and then died before marking the row dead, the next tick tried to store 7. The check rejected it, the transaction rolled back, and every later tick hit the same error. The homeowner was never told, and the row never became the dead letter a person is supposed to review.

**What we changed.** The claim stores `LEAST(attempts + 1, 6)`. `tests/notifications.integration.test.ts` leaves a row pending with `attempts = 6` and checks that the next delivery marks it dead without releasing the slot. The test failed on the check constraint before that change.

## Plan worker would stall on a project it could not plan (Anthony Lim, Nov 9)

**Prompt.** Build the projects endpoints and a worker that turns pending projects into a rule-based plan, following the README's plan for projects and slots.

**What it produced.** A worker query that picked the oldest `pending` project with `FOR UPDATE SKIP LOCKED`, inserted its tasks at positions 1, 2, 3... and set it to `ready`. Its tests all passed.

**What was wrong.** Running the race script next to the worker showed the gap. The race script and the bookings tests insert `pending` projects that already have a task at position 1. The worker would pick such a project, fail on `UNIQUE (project_id, position)` and roll back, and the project would stay pending. Because the worker always takes the oldest pending project first, it would hit the same row on every tick, and no project behind it would ever be planned. The tests missed it because they only ever planned projects created through the API.

**What we changed.** The worker only picks pending projects that have no tasks yet (`AND NOT EXISTS (SELECT 1 FROM tasks ...)`), and `tests/projects.integration.test.ts` now reproduces the stuck project. We checked that the test fails without the fix. The general risk remains for the LLM planner: a project whose plan fails every time will still need a retry count and a final `failed`, not an endless retry.

## Wrong explanation of what stops double planning (Anthony Lim, Nov 9)

**Prompt.** Same task: make sure two worker processes can never plan the same project twice.

**What it produced.** A comment on the worker query saying that `SKIP LOCKED` is what stops a second worker from planning the same project again.

**What was wrong.** The code was right but the explanation was not, and it is exactly what an oral defense asks about. `FOR UPDATE` is what prevents double planning: it holds the row lock until `COMMIT`. Without `SKIP LOCKED`, a second worker would wait, then re-check `plan_status = 'pending'` against the committed row (READ COMMITTED) and find nothing to do. `SKIP LOCKED` only spares it the wait so it can move on to another project. The unique `(project_id, position)` index and the conditional `UPDATE ... WHERE plan_status = 'pending'` are backstops.

**What we changed.** Rewrote the comment in `src/data/plan-repository.ts` to name each mechanism and what it does. The test "plans a project once even when two workers race for it" fires four planners at one project and checks that exactly one plans it.

## Every contractor saw the same made-up company (Andrew Ungureanu, Nov 8)

**Prompt.** Build a simple, professional-looking test front end.

**What it produced.** A contractor page that showed one hardcoded company, "Électricité Bouchard", and its sample times to every contractor account, because the backend had no contractor profiles yet. The shortcut was mentioned in one line of a long summary.

**What was wrong.** After registering as a contractor, I saw another company's name and calendar on my own account. I asked why, then why the assistant had chosen to fake it, then whether registration should ask for the contractor's details instead. The placeholder also hid a real gap: contractor search had no real data to read, because nothing stored a contractor's company, trade or regions.

**What we changed.** Registration now collects company name, trade and regions, and `createUser` in `src/data/auth-repository.ts` creates the account and the company in one transaction, so a contractor can never exist without one. Added migration `002_contractors` and tests that an invalid profile creates no account. `GET /v1/me` returns the profile, and the contractor page shows it.

## Compose file crashed on its first build (Andrew Ungureanu, Nov 8)

**Prompt.** Set up the whole tech stack so the service runs with one command.

**What it produced.** A Compose file in which `api`, `worker` and `migrate` all had `build: .` and the same image name.

**What was wrong.** The three builds ran at the same time and failed with `image "docker.io/library/chantier:latest": already exists`. Nothing started.

**What we changed.** Only `api` builds the image. `worker` and `migrate` reuse it with `pull_policy: never`. We confirmed the fix by running the whole stack, then stopping Postgres to check that `/readyz` returns 503 and recovers.

## A test passed while the bug was still there (Andrew Ungureanu, Nov 8)

**Prompt.** Same front-end task.

**What it produced.** A style for time-slot buttons in which the hover rule overrode the selected rule, so a selected slot showed white text on light gray while the mouse was over it. The check written to confirm the fix passed.

**What was wrong.** The check read the colors during the 150 ms transition and found white text on a white background, and it only tested that the color had changed, not that it was readable. A screenshot showed the bug, and the passing check would have hidden it.

**What we changed.** Added a hover rule for the selected state, and changed the check to wait for the transition and require the exact expected colors: white text on the dark ink color.

## To add: Mohamad Addasi

Add at least one real case, in the same format: the prompt, what the AI produced, what was wrong, and what you changed. Good candidates are places where you had to correct AI-written code or explanations in the contract, the conformance check, the booking claim, idempotency or the race script.
