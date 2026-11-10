import { REGIONS } from './catalog.js';
import type { Caller } from './token-service.js';
import { notFound, readChoice, readPathId, readText, requireRole } from './validation.js';

export type PlanStatus = 'pending' | 'ready' | 'failed';
export type PlanSource = 'llm' | 'template';

export interface Task {
  id: string;
  position: number;
  title: string;
  trade: string;
}

/** A project as the contract describes it. Times are ISO 8601 strings. */
export interface Project {
  id: string;
  description: string;
  region: string;
  address: string;
  planStatus: PlanStatus;
  planSource: PlanSource | null;
  createdAt: string;
  tasks: Task[];
}

export interface NewProject {
  ownerId: string;
  description: string;
  region: string;
  address: string;
}

export interface ProjectStore {
  create(project: NewProject): Promise<Project>;
  /** Only projects whose owner is `ownerId`. The ownership rule is part of the query. */
  listOwned(ownerId: string): Promise<Project[]>;
  /** Null when the project does not exist or belongs to someone else. */
  findOwned(projectId: string, ownerId: string): Promise<Project | null>;
}

export class ProjectService {
  constructor(private readonly store: ProjectStore) {}

  /**
   * Stores the project with `planStatus: pending` and no tasks. The worker writes the
   * plan later, so this never waits on plan generation.
   */
  async create(caller: Caller, body: unknown): Promise<Project> {
    requireRole(caller, 'homeowner');
    const { description, region, address } = (body ?? {}) as Record<string, unknown>;
    return this.store.create({
      ownerId: caller.id,
      description: readText('description', description, 10, 2000),
      region: readChoice('region', region, REGIONS),
      address: readText('address', address, 5, 200),
    });
  }

  async list(caller: Caller): Promise<Project[]> {
    requireRole(caller, 'homeowner');
    return this.store.listOwned(caller.id);
  }

  /** Someone else's project is reported as not found, so ids cannot be probed. */
  async find(caller: Caller, projectId: unknown): Promise<Project> {
    requireRole(caller, 'homeowner');
    const project = await this.store.findOwned(readPathId(projectId), caller.id);
    if (!project) {
      throw notFound();
    }
    return project;
  }
}
