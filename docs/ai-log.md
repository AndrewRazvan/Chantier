# AI collaboration log

Real cases where an AI assistant's output was wrong, incomplete or unsafe, and what we changed. The report picks 3-5 of these. Newest first. Each entry names the founder who caught it.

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

**Prompt.** Build the test front end: "keep it simple and professional and non ai looking".

**What it produced.** A contractor page that showed one hardcoded company, "Électricité Bouchard", and its sample times to every contractor account, because the backend had no contractor profiles yet. The shortcut was mentioned in one line of a long summary.

**What was wrong.** After registering as a contractor, I saw another company's name and calendar on my own account and questioned it. The placeholder also hid a real gap: contractor search had no real data to read, because nothing stored a contractor's company, trade or regions.

**What we changed.** Registration now collects company name, trade and regions, and `createUser` in `src/data/auth-repository.ts` creates the account and the company in one transaction, so a contractor can never exist without one. Added migration `002_contractors` and tests that an invalid profile creates no account. `GET /v1/me` returns the profile, and the contractor page shows it.

## Compose file crashed on its first build (Andrew Ungureanu, Nov 8)

**Prompt.** "ok lets start with the tech stack … can you set up everything"

**What it produced.** A Compose file in which `api`, `worker` and `migrate` all had `build: .` and the same image name.

**What was wrong.** The three builds ran at the same time and failed with `image "docker.io/library/chantier:latest": already exists`. Nothing started.

**What we changed.** Only `api` builds the image. `worker` and `migrate` reuse it with `pull_policy: never`. We confirmed the fix by running the whole stack, then stopping Postgres to check that `/readyz` returns 503 and recovers.

## A test passed while the bug was still there (Andrew Ungureanu, Nov 8)

**Prompt.** Same front-end task.

**What it produced.** A style for time-slot buttons in which the hover rule overrode the selected rule, so a selected slot showed white text on light gray while the mouse was over it. The check written to confirm the fix passed.

**What was wrong.** The check read the colors during the 150 ms transition and found white text on a white background, and it only tested that the color had changed, not that it was readable. A screenshot showed the bug, and the passing check would have hidden it.

**What we changed.** Added a hover rule for the selected state, and changed the check to wait for the transition and require the exact expected colors: white text on the dark ink color.

## To add: Mohamad Addasi and Mijan Ullah

Add at least one real case each, in the same format: the prompt, what the AI produced, what was wrong, and what you changed. Good candidates are places where you had to correct AI-written code or explanations in the contract, the conformance check, the booking claim, idempotency or the race script.
