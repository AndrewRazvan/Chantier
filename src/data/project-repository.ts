import type pg from 'pg';
import type {
  NewProject,
  PlanSource,
  PlanStatus,
  Project,
  ProjectStore,
  Task,
} from '../domain/project-service.js';

interface ProjectRow {
  id: string;
  description: string;
  region: string;
  address: string;
  plan_status: PlanStatus;
  plan_source: PlanSource | null;
  created_at: Date;
  tasks: Task[];
}

const toProject = (row: ProjectRow): Project => ({
  id: row.id,
  description: row.description,
  region: row.region,
  address: row.address,
  planStatus: row.plan_status,
  planSource: row.plan_source,
  createdAt: row.created_at.toISOString(),
  tasks: row.tasks,
});

// Each project with its tasks in plan order, as one row. `ownerFilter` must scope by owner.
const selectProjects = (ownerFilter: string) => `
  SELECT p.id, p.description, p.region, p.address, p.plan_status, p.plan_source, p.created_at,
         COALESCE(
           (SELECT json_agg(json_build_object(
                     'id', t.id, 'position', t.position, 'title', t.title, 'trade', t.trade)
                   ORDER BY t.position)
            FROM tasks t WHERE t.project_id = p.id),
           '[]'::json) AS tasks
  FROM projects p
  WHERE ${ownerFilter}
  ORDER BY p.created_at DESC, p.id`;

export class ProjectRepository implements ProjectStore {
  constructor(private readonly pool: pg.Pool) {}

  async create({ ownerId, description, region, address }: NewProject): Promise<Project> {
    const { rows } = await this.pool.query<ProjectRow>(
      `INSERT INTO projects (owner_id, description, region, address)
       VALUES ($1, $2, $3, $4)
       RETURNING id, description, region, address, plan_status, plan_source, created_at,
                 '[]'::json AS tasks`,
      [ownerId, description, region, address],
    );
    return toProject(rows[0]!);
  }

  async listOwned(ownerId: string): Promise<Project[]> {
    const { rows } = await this.pool.query<ProjectRow>(selectProjects('p.owner_id = $1'), [ownerId]);
    return rows.map(toProject);
  }

  async findOwned(projectId: string, ownerId: string): Promise<Project | null> {
    const { rows } = await this.pool.query<ProjectRow>(
      selectProjects('p.id = $1 AND p.owner_id = $2'),
      [projectId, ownerId],
    );
    return rows[0] ? toProject(rows[0]) : null;
  }
}
