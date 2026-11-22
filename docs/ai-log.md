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
