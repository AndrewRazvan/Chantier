import { randomUUID } from 'node:crypto';
import { pino } from 'pino';
import request from 'supertest';
import { afterAll, describe, expect, it } from 'vitest';
import { createDatabase } from '../src/data/db.js';
import { PlanRepository } from '../src/data/plan-repository.js';
import { ProjectRepository } from '../src/data/project-repository.js';
import type { AuthService } from '../src/domain/auth-service.js';
import type { BookingService } from '../src/domain/booking-service.js';
import type { ContractorService } from '../src/domain/contractor-service.js';
import { PLAN_LEASE_MS, PlanService, type PlanGenerator } from '../src/domain/plan-service.js';
import { ProjectService } from '../src/domain/project-service.js';
import type { SlotService } from '../src/domain/slot-service.js';
import type { Role } from '../src/domain/token-service.js';
import { createApp } from '../src/interface/app.js';
import { Contract } from './conformance/contract.js';
import { createTestTokens, noRateLimit } from './support.js';

// Needs a migrated Postgres, like the other integration tests.
const url = process.env.TEST_DATABASE_URL;
const EMAIL_DOMAIN = 'projects-test.chantier.invalid';
const BODY = {
  description: 'Redo my kitchen and move the sink to the island',
  region: 'Laval',
  address: '12 rue des Érables',
};

describe.skipIf(!url)('projects against Postgres', async () => {
  const db = createDatabase(url ?? '');
  const tokens = await createTestTokens();
  const app = createApp({
    db,
    logger: pino({ level: 'silent' }),
    authService: {} as AuthService,
    tokens,
    contractorService: {} as ContractorService,
    bookingService: {} as BookingService,
    projectService: new ProjectService(new ProjectRepository(db.pool)),
    slotService: {} as SlotService,
    rateLimiter: noRateLimit,
  });
  const planner = new PlanService(new PlanRepository(db.pool));
  const contract = Contract.load('openapi/openapi.yaml');

  afterAll(async () => {
    await db.pool.query(`DELETE FROM users WHERE email LIKE $1`, [`%@${EMAIL_DOMAIN}`]);
    await db.close();
  });

  async function newUser(role: Role) {
    const { rows } = await db.pool.query<{ id: string }>(
      `INSERT INTO users (email, password_hash, role) VALUES ($1, 'x', $2) RETURNING id`,
      [`${randomUUID()}@${EMAIL_DOMAIN}`, role],
    );
    const id = rows[0]!.id;
    return { id, token: await tokens.issueAccessToken({ id, role }) };
  }

  /** Every response is also checked against the contract. */
  async function call(method: 'get' | 'post', path: string, template: string, token?: string, body?: object) {
    let req = request(app)[method](path);
    if (token) {
      req = req.set('Authorization', `Bearer ${token}`);
    }
    const res = await (body ? req.send(body) : req);
    expect(contract.check(method, template, res.status, res.headers['content-type'] ?? '', res.body)).toEqual([]);
    return res;
  }

  const create = (token: string, body: object = BODY) =>
    call('post', '/v1/projects', '/v1/projects', token, body);
  const get = (token: string, id: string) =>
    call('get', `/v1/projects/${id}`, '/v1/projects/{projectId}', token);

  it('creates a pending project and answers 202 at once', async () => {
    const owner = await newUser('homeowner');
    const res = await create(owner.token);

    expect(res.status).toBe(202);
    expect(res.headers.location).toBe(`/v1/projects/${res.body.id}`);
    expect(res.body).toMatchObject({ ...BODY, planStatus: 'pending', planSource: null, tasks: [] });
  });

  it('shows the plan once the worker has written it, in task order', async () => {
    const owner = await newUser('homeowner');
    const { body: project } = await create(owner.token);

    expect(await planner.planPending(1, project.id)).toBe(1);
    const res = await get(owner.token, project.id);

    expect(res.body).toMatchObject({ planStatus: 'ready', planSource: 'template' });
    expect(res.body.tasks.map((t: { position: number; trade: string }) => [t.position, t.trade])).toEqual([
      [1, 'demolition'],
      [2, 'plumbing'],
      [3, 'electrical'],
      [4, 'drywall'],
      [5, 'finishing'],
    ]);
  });

  it('marks a project it cannot plan as failed, with no tasks', async () => {
    const owner = await newUser('homeowner');
    const { body: project } = await create(owner.token, { ...BODY, description: 'Something about my car' });

    await planner.planPending(1, project.id);
    expect((await get(owner.token, project.id)).body).toMatchObject({ planStatus: 'failed', tasks: [] });
  });

  it('plans a project once even when two workers race for it', async () => {
    const owner = await newUser('homeowner');
    const { body: project } = await create(owner.token);

    const runs = await Promise.all([1, 2, 3, 4].map(() => planner.planPending(1, project.id)));
    expect(runs.reduce((a, b) => a + b, 0)).toBe(1);
    expect((await get(owner.token, project.id)).body.tasks).toHaveLength(5);
  });

  it('passes over a pending project that already has tasks instead of failing on it', async () => {
    const owner = await newUser('homeowner');
    const { body: stuck } = await create(owner.token);
    await db.pool.query(
      `INSERT INTO tasks (project_id, position, title, trade) VALUES ($1, 1, 'Wiring', 'electrical')`,
      [stuck.id],
    );

    expect(await planner.planPending(1, stuck.id)).toBe(0);
    expect((await get(owner.token, stuck.id)).body).toMatchObject({ planStatus: 'pending' });
  });

  it('lists only the caller’s projects, newest first', async () => {
    const owner = await newUser('homeowner');
    const other = await newUser('homeowner');
    const first = await create(owner.token);
    const second = await create(owner.token);
    await create(other.token);

    const res = await call('get', '/v1/projects', '/v1/projects', owner.token);
    expect(res.body.projects.map((p: { id: string }) => p.id)).toEqual([second.body.id, first.body.id]);
  });

  it('hides another homeowner’s project as not found (IDOR)', async () => {
    const owner = await newUser('homeowner');
    const attacker = await newUser('homeowner');
    const { body: project } = await create(owner.token);

    const res = await get(attacker.token, project.id);
    expect(res.status).toBe(404);
    expect(res.body.code).toBe('not_found');
    expect(JSON.stringify(res.body)).not.toContain(BODY.address);
  });

  it('answers a missing project the same way as someone else’s', async () => {
    const owner = await newUser('homeowner');
    expect((await get(owner.token, randomUUID())).status).toBe(404);
    expect((await get(owner.token, 'not-a-uuid')).status).toBe(404);
  });

  it('refuses contractors and anonymous callers', async () => {
    const contractor = await newUser('contractor');
    expect((await create(contractor.token)).status).toBe(403);
    expect((await call('get', '/v1/projects', '/v1/projects', contractor.token)).status).toBe(403);
    expect((await call('post', '/v1/projects', '/v1/projects', undefined, BODY)).status).toBe(401);
  });

  it('refuses invalid input without storing anything', async () => {
    const owner = await newUser('homeowner');
    const res = await create(owner.token, { ...BODY, region: 'Toronto' });
    expect(res.status).toBe(422);
    expect(res.body.code).toBe('validation_error');
    expect((await call('get', '/v1/projects', '/v1/projects', owner.token)).body.projects).toEqual([]);
  });

  describe('with an LLM planner', () => {
    const fence = { ...BODY, description: 'Build a cedar fence around the backyard' };
    const llmTasks = [
      { title: 'Fence posts', trade: 'landscaping' },
      { title: 'Stain the fence', trade: 'painting' },
    ];

    /** A generator whose answer the test releases, to hold a worker mid-call. */
    function heldGenerator() {
      let release!: (value: unknown) => void;
      const answer = new Promise((resolve) => (release = resolve));
      let calls = 0;
      const generator: PlanGenerator = {
        generate: async () => {
          calls += 1;
          return answer;
        },
      };
      return { generator, release, calls: () => calls };
    }

    it('saves the model’s plan with planSource llm, for a job no template knows', async () => {
      const owner = await newUser('homeowner');
      const { body: project } = await create(owner.token, fence);
      const llmPlanner = new PlanService(new PlanRepository(db.pool), {
        generate: async () => ({ tasks: llmTasks }),
      });

      expect(await llmPlanner.planPending(1, project.id)).toBe(1);
      const res = await get(owner.token, project.id);
      expect(res.body).toMatchObject({ planStatus: 'ready', planSource: 'llm' });
      expect(res.body.tasks.map((t: { title: string; trade: string }) => [t.title, t.trade])).toEqual([
        ['Fence posts', 'landscaping'],
        ['Stain the fence', 'painting'],
      ]);
    });

    it('does not hand a project to a second worker while the first waits on the model', async () => {
      const owner = await newUser('homeowner');
      const { body: project } = await create(owner.token, fence);
      const held = heldGenerator();
      const first = new PlanService(new PlanRepository(db.pool), held.generator).planPending(1, project.id);
      while (held.calls() === 0) {
        await new Promise((resolve) => setTimeout(resolve, 5));
      }

      // The first worker is mid-call with no transaction open; the lease keeps others off.
      expect(await planner.planPending(1, project.id)).toBe(0);
      held.release({ tasks: llmTasks });
      expect(await first).toBe(1);
      expect((await get(owner.token, project.id)).body).toMatchObject({ planStatus: 'ready', planSource: 'llm' });
    });

    it('plans a project again once a crashed worker’s lease runs out', async () => {
      const owner = await newUser('homeowner');
      const { body: project } = await create(owner.token);
      const repository = new PlanRepository(db.pool);
      const now = new Date();
      // A worker claims it and dies without saving.
      expect(await repository.claimNextPending(now, new Date(now.getTime() + PLAN_LEASE_MS), project.id)).not.toBeNull();
      expect(await planner.planPending(1, project.id)).toBe(0);

      const later = new Date(now.getTime() + PLAN_LEASE_MS + 1000);
      const rescuer = new PlanService(repository, undefined, undefined, () => later);
      expect(await rescuer.planPending(1, project.id)).toBe(1);
      expect((await get(owner.token, project.id)).body).toMatchObject({ planStatus: 'ready' });
    });

    it('writes the tasks once when two workers save the same project', async () => {
      const owner = await newUser('homeowner');
      const { body: project } = await create(owner.token);
      const repository = new PlanRepository(db.pool);
      const plan = { status: 'ready' as const, source: 'llm' as const, tasks: llmTasks };

      const saves = await Promise.all([repository.savePlan(project.id, plan), repository.savePlan(project.id, plan)]);
      expect(saves.filter(Boolean)).toHaveLength(1);
      expect((await get(owner.token, project.id)).body.tasks).toHaveLength(2);
    });
  });
});
