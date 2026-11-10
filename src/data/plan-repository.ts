import type pg from 'pg';
import type { PendingProject, PlanResult, PlanStore } from '../domain/plan-service.js';

export class PlanRepository implements PlanStore {
  constructor(private readonly pool: pg.Pool) {}

  async planNextPending(
    decide: (project: PendingProject) => Promise<PlanResult>,
    onlyProjectId?: string,
  ): Promise<string | null> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      // FOR UPDATE keeps the row locked until COMMIT, so no other worker can plan it at the
      // same time. SKIP LOCKED makes that worker move on to the next project instead of
      // waiting. Backstops: UNIQUE (project_id, position) on tasks, and the conditional
      // UPDATE below only moves a project out of 'pending' once.
      // A project that already has tasks was not written by a planner (seed or test data);
      // picking it would fail on UNIQUE (project_id, position) on every tick and, being
      // the oldest, block every project behind it.
      const { rows } = await client.query<PendingProject>(
        `SELECT id, description FROM projects p
         WHERE plan_status = 'pending' AND ($1::uuid IS NULL OR id = $1)
           AND NOT EXISTS (SELECT 1 FROM tasks t WHERE t.project_id = p.id)
         ORDER BY created_at, id
         LIMIT 1
         FOR UPDATE SKIP LOCKED`,
        [onlyProjectId ?? null],
      );
      const project = rows[0];
      if (!project) {
        await client.query('COMMIT');
        return null;
      }

      const plan = await decide(project);
      if (plan.status === 'ready') {
        // One statement for every task; positions start at 1 in plan order.
        await client.query(
          `INSERT INTO tasks (project_id, position, title, trade)
           SELECT $1, t.ord, t.title, t.trade
           FROM unnest($2::text[], $3::text[]) WITH ORDINALITY AS t(title, trade, ord)`,
          [project.id, plan.tasks.map((t) => t.title), plan.tasks.map((t) => t.trade)],
        );
      }
      await client.query(
        `UPDATE projects SET plan_status = $2, plan_source = $3
         WHERE id = $1 AND plan_status = 'pending'`,
        [project.id, plan.status, plan.status === 'ready' ? plan.source : null],
      );
      await client.query('COMMIT');
      return project.id;
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }
}
