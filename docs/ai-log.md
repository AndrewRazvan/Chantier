# AI collaboration log

Real cases where an AI assistant's output was wrong, incomplete or unsafe, and what we changed. The report picks 3-5 of these. Newest first. Each entry names the founder who caught it.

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
