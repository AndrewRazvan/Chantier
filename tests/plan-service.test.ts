import { describe, expect, it } from 'vitest';
import { TRADES } from '../src/domain/catalog.js';
import { PlanService, templatePlan, type PlanStore } from '../src/domain/plan-service.js';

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

describe('PlanService', () => {
  it('plans pending projects until none is left, up to the limit', async () => {
    const pending = ['p1', 'p2', 'p3'];
    const store: PlanStore = {
      async planNextPending(decide) {
        const id = pending.shift();
        if (id) {
          await decide({ id, description: 'kitchen' });
        }
        return id ?? null;
      },
    };
    expect(await new PlanService(store).planPending(2)).toBe(2);
    expect(await new PlanService(store).planPending(10)).toBe(1);
  });
});
