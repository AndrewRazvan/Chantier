import { describe, expect, it } from 'vitest';
import { TRADES } from '../src/domain/catalog.js';
import {
  MAX_PLAN_TASKS,
  PLAN_LEASE_MS,
  PlanService,
  templatePlan,
  validateLlmPlan,
  type PlanGenerator,
  type PlanOutcome,
  type PlanResult,
  type PlanStore,
} from '../src/domain/plan-service.js';

const trades = (description: string) => {
  const plan = templatePlan(description);
  return plan.status === 'ready' ? plan.tasks.map((task) => task.trade) : plan.status;
};

describe('templatePlan', () => {
  it.each([
    ['Redo my kitchen and move the sink to the island', ['demolition', 'plumbing', 'electrical', 'drywall', 'finishing']],
    ['Turn my backyard into a patio with a garden', ['grading', 'patio', 'landscaping']],
    ['Get the house ready for the move-out inspection', ['junk removal', 'painting', 'cleaning']],
    ['Refaire la salle de bain au complet', ['demolition', 'plumbing', 'electrical', 'drywall', 'finishing']],
    ['Finish the basement', ['demolition', 'electrical', 'drywall', 'painting']],
  ])('plans "%s"', (description, expected) => {
    expect(trades(description)).toEqual(expected);
  });

  it('fails instead of guessing when nothing matches', () => {
    expect(templatePlan('Something about my car')).toEqual({ status: 'failed' });
  });

  it('only uses trades from the catalog', () => {
    for (const description of ['kitchen', 'bathroom', 'yard', 'move-out', 'basement', 'paint']) {
      const plan = templatePlan(description);
      expect(plan.status).toBe('ready');
      if (plan.status === 'ready') {
        expect(plan.tasks.every((task) => TRADES.includes(task.trade))).toBe(true);
      }
    }
  });

  it('hands out copies, so a caller cannot change the template', () => {
    const first = templatePlan('kitchen');
    if (first.status === 'ready') {
      first.tasks[0]!.title = 'changed';
    }
    const second = templatePlan('kitchen');
    expect(second.status === 'ready' && second.tasks[0]!.title).toBe('Demolition');
  });
});

describe('validateLlmPlan', () => {
  const task = (title: string, trade: string) => ({ title, trade });

  it('accepts tasks with catalog trades, tidying case and spacing', () => {
    expect(
      validateLlmPlan({ tasks: [task('  Build  the fence ', 'Landscaping'), task('Paint it', 'painting')] }),
    ).toEqual({
      ok: true,
      tasks: [task('Build the fence', 'landscaping'), task('Paint it', 'painting')],
    });
  });

  it('drops fields it did not ask for', () => {
    const check = validateLlmPlan({ tasks: [{ ...task('Paint', 'painting'), cost: 9000 }], note: 'hi' });
    expect(check).toEqual({ ok: true, tasks: [task('Paint', 'painting')] });
  });

  it.each([
    ['null', null],
    ['a string', 'paint the house'],
    ['no tasks key', { steps: [] }],
    ['tasks not an array', { tasks: 'paint' }],
    ['an empty plan', { tasks: [] }],
    ['too many tasks', { tasks: Array(MAX_PLAN_TASKS + 1).fill(task('Paint', 'painting')) }],
    ['a trade outside the catalog', { tasks: [task('Roof', 'roofing')] }],
    ['a missing trade', { tasks: [{ title: 'Paint' }] }],
    ['a non-string title', { tasks: [{ title: 42, trade: 'painting' }] }],
    ['a blank title', { tasks: [task('   ', 'painting')] }],
    ['a very long title', { tasks: [task('x'.repeat(81), 'painting')] }],
    ['a title with control characters', { tasks: [task('Paint\u0000now', 'painting')] }],
    ['a null task', { tasks: [null] }],
  ])('rejects %s', (_, raw) => {
    expect(validateLlmPlan(raw).ok).toBe(false);
  });

  it('rejects a bad task even when the others are fine, rather than keeping part of the plan', () => {
    expect(validateLlmPlan({ tasks: [task('Paint', 'painting'), task('Roof', 'roofing')] }).ok).toBe(false);
  });
});

const NOW = new Date('2030-01-01T12:00:00Z');

/** A store holding pending projects in order and recording what was claimed and saved. */
function fakeStore(projects: { id: string; description: string }[]) {
  const queue = [...projects];
  const claims: { now: Date; leaseUntil: Date; only?: string }[] = [];
  const saved: { id: string; plan: PlanResult }[] = [];
  const store: PlanStore = {
    async claimNextPending(now, leaseUntil, only) {
      claims.push({ now, leaseUntil, only });
      return queue.shift() ?? null;
    },
    async savePlan(id, plan) {
      saved.push({ id, plan });
      return true;
    },
  };
  return { store, claims, saved };
}

function planner(store: PlanStore, generator?: PlanGenerator) {
  const outcomes: PlanOutcome[] = [];
  const service = new PlanService(store, generator, (o) => outcomes.push(o), () => NOW);
  return { service, outcomes };
}

const generatorReturning = (value: unknown): PlanGenerator => ({ generate: async () => value });

describe('PlanService', () => {
  it('plans pending projects until none is left, up to the limit', async () => {
    const { store } = fakeStore(['p1', 'p2', 'p3'].map((id) => ({ id, description: 'kitchen' })));
    expect(await new PlanService(store).planPending(2)).toBe(2);
    expect(await new PlanService(store).planPending(10)).toBe(1);
  });

  it('leases each project before planning it', async () => {
    const { store, claims } = fakeStore([{ id: 'p1', description: 'kitchen' }]);
    await planner(store).service.planPending(1, 'p1');
    expect(claims[0]).toEqual({ now: NOW, leaseUntil: new Date(NOW.getTime() + PLAN_LEASE_MS), only: 'p1' });
  });

  it('uses templates only when no generator is configured', async () => {
    const { store, saved } = fakeStore([{ id: 'p1', description: 'Redo my kitchen' }]);
    const { service, outcomes } = planner(store);
    await service.planPending(1);
    expect(saved[0]!.plan).toMatchObject({ status: 'ready', source: 'template' });
    expect(outcomes[0]).not.toHaveProperty('llmRejected');
  });

  it('saves a valid LLM plan, even for a job the templates do not know', async () => {
    const { store, saved } = fakeStore([{ id: 'p1', description: 'Build a fence around the yard' }]);
    const tasks = [{ title: 'Fence posts', trade: 'landscaping' }];
    const { service, outcomes } = planner(store, generatorReturning({ tasks }));
    await service.planPending(1);
    expect(saved[0]!.plan).toEqual({ status: 'ready', source: 'llm', tasks });
    expect(outcomes[0]).toEqual({ projectId: 'p1', status: 'ready', source: 'llm', saved: true });
  });

  it('falls back to the template when the model answers with an unusable plan', async () => {
    const { store, saved } = fakeStore([{ id: 'p1', description: 'Redo my kitchen' }]);
    const { service, outcomes } = planner(store, generatorReturning({ tasks: [{ title: 'Roof', trade: 'roofing' }] }));
    await service.planPending(1);
    expect(saved[0]!.plan).toMatchObject({ status: 'ready', source: 'template' });
    expect(outcomes[0]!.llmRejected).toMatch(/^invalid plan: .*outside the catalog/);
  });

  it('falls back to the template when the call fails', async () => {
    const { store, saved } = fakeStore([{ id: 'p1', description: 'Redo my kitchen' }]);
    const failing: PlanGenerator = { generate: async () => Promise.reject(new Error('llm answered 503')) };
    const { service, outcomes } = planner(store, failing);
    await service.planPending(1);
    expect(saved[0]!.plan).toMatchObject({ status: 'ready', source: 'template' });
    expect(outcomes[0]!.llmRejected).toBe('call failed: llm answered 503');
  });

  it('fails the project when neither the model nor a template can plan it', async () => {
    const { store, saved } = fakeStore([{ id: 'p1', description: 'Something about my car' }]);
    const { service } = planner(store, generatorReturning({ tasks: [] }));
    await service.planPending(1);
    expect(saved[0]!.plan).toEqual({ status: 'failed' });
  });

  it('reports a plan another worker saved first', async () => {
    const { store } = fakeStore([{ id: 'p1', description: 'kitchen' }]);
    store.savePlan = async () => false;
    const { service, outcomes } = planner(store);
    await service.planPending(1);
    expect(outcomes[0]!.saved).toBe(false);
  });
});
