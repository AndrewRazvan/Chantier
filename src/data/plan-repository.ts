import type pg from 'pg';
import type { PendingProject, PlanResult, PlanStore } from '../domain/plan-service.js';

export class PlanRepository implements PlanStore {
  constructor(private readonly pool: pg.Pool) {}

  /**
   * One statement, so the row lock lasts only as long as it does. FOR UPDATE SKIP LOCKED
   * stops two workers taking the same project at the same instant; the lease it sets
   * stops a second worker taking it while the first is still waiting on the model.
   *
   * A project that already has tasks was not written by a planner (seed or test data).
   * Picking it would fail on UNIQUE (project_id, position) on every tick and, being the
   * oldest, block every project behind it.
   */
  async claimNextPending(
    now: Date,
    leaseUntil: Date,
    onlyProjectId?: string,
  ): Promise<PendingProject | null> {
    const { rows } = await this.pool.query<PendingProject>(
      `UPDATE projects SET plan_claimed_until = $2
       WHERE id = (
         SELECT id FROM projects p
         WHERE plan_status = 'pending'
           AND (plan_claimed_until IS NULL OR plan_claimed_until <= $1)
           AND ($3::uuid IS NULL OR id = $3)
           AND NOT EXISTS (SELECT 1 FROM tasks t WHERE t.project_id = p.id)
         ORDER BY created_at, id
         LIMIT 1
         FOR UPDATE SKIP LOCKED
       )
       RETURNING id, description`,
      [now, leaseUntil, onlyProjectId ?? null],
    );
    return rows[0] ?? null;
  }

  /**
   * The conditional UPDATE runs first and locks the project. If a lease ran out and two
   * workers both reach this point, the second waits on that lock, then finds the project
   * no longer pending, writes nothing and returns false. Tasks are only inserted by the
   * worker whose UPDATE moved the project out of 'pending'.
   */
  async savePlan(projectId: string, plan: PlanResult): Promise<boolean> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const { rowCount } = await client.query(
        `UPDATE projects SET plan_status = $2, plan_source = $3, plan_claimed_until = NULL
         WHERE id = $1 AND plan_status = 'pending'`,
        [projectId, plan.status, plan.status === 'ready' ? plan.source : null],
      );
      if (rowCount === 1 && plan.status === 'ready') {
        // One statement for every task; positions start at 1 in plan order.
        await client.query(
          `INSERT INTO tasks (project_id, position, title, trade)
           SELECT $1, t.ord, t.title, t.trade
           FROM unnest($2::text[], $3::text[]) WITH ORDINALITY AS t(title, trade, ord)`,
          [projectId, plan.tasks.map((t) => t.title), plan.tasks.map((t) => t.trade)],
        );
      }
      await client.query('COMMIT');
      return rowCount === 1;
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }
}
