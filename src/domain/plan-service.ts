import type { PlanSource } from './project-service.js';

export interface PlannedTask {
  title: string;
  trade: string;
}

export type PlanResult =
  | { status: 'ready'; source: PlanSource; tasks: PlannedTask[] }
  | { status: 'failed' };

export interface PendingProject {
  id: string;
  description: string;
}

export interface PlanStore {
  /**
   * Locks one pending project that no other worker holds, asks `decide` for its plan and
   * writes the result in the same transaction. Returns the project id, or null when none
   * is pending. `onlyProjectId` limits it to one project.
   */
  planNextPending(
    decide: (project: PendingProject) => Promise<PlanResult>,
    onlyProjectId?: string,
  ): Promise<string | null>;
}

interface Template {
  name: string;
  keywords: RegExp;
  tasks: PlannedTask[];
}

// Ordered: the first template whose keywords match wins. Trades come from the catalog.
const TEMPLATES: Template[] = [
  {
    name: 'kitchen',
    keywords: /\b(kitchen|cuisine|countertop|cabinet)s?\b/i,
    tasks: [
      { title: 'Demolition', trade: 'demolition' },
      { title: 'Plumbing rough-in', trade: 'plumbing' },
      { title: 'Electrical rough-in', trade: 'electrical' },
      { title: 'Drywall', trade: 'drywall' },
      { title: 'Finishing', trade: 'finishing' },
    ],
  },
  {
    name: 'bathroom',
    keywords: /\b(bathroom|salle de bain|shower|bathtub|toilet)s?\b/i,
    tasks: [
      { title: 'Demolition', trade: 'demolition' },
      { title: 'Plumbing rough-in', trade: 'plumbing' },
      { title: 'Electrical rough-in', trade: 'electrical' },
      { title: 'Drywall', trade: 'drywall' },
      { title: 'Tiling and fixtures', trade: 'finishing' },
    ],
  },
  {
    name: 'yard',
    keywords: /\b(backyard|yard|patio|garden|lawn|sod|landscap\w*|terrasse)\b/i,
    tasks: [
      { title: 'Grading and drainage', trade: 'grading' },
      { title: 'Patio', trade: 'patio' },
      { title: 'Sod and planting', trade: 'landscaping' },
    ],
  },
  {
    name: 'move-out',
    keywords: /\b(move[- ]?out|moving|déménagement|inspection|clean\w*|junk)\b/i,
    tasks: [
      { title: 'Junk removal', trade: 'junk removal' },
      { title: 'Painting touch-ups', trade: 'painting' },
      { title: 'Deep cleaning', trade: 'cleaning' },
    ],
  },
  {
    name: 'renovation',
    keywords: /\b(basement|sous-sol|renovat\w*|rénovation|room|wall)s?\b/i,
    tasks: [
      { title: 'Demolition', trade: 'demolition' },
      { title: 'Electrical rough-in', trade: 'electrical' },
      { title: 'Drywall', trade: 'drywall' },
      { title: 'Painting', trade: 'painting' },
    ],
  },
  {
    name: 'painting',
    keywords: /\b(paint\w*|peinture)\b/i,
    tasks: [{ title: 'Painting', trade: 'painting' }],
  },
];

/**
 * The rule-based plan: the tasks of the first template that matches the description.
 * A description that matches nothing fails rather than getting a made-up plan.
 */
export function templatePlan(description: string): PlanResult {
  const template = TEMPLATES.find(({ keywords }) => keywords.test(description));
  return template
    ? { status: 'ready', source: 'template', tasks: template.tasks.map((task) => ({ ...task })) }
    : { status: 'failed' };
}

/**
 * Runs in the worker, never in a request. The LLM planner will plug in here, with
 * `templatePlan` as its fallback.
 */
export class PlanService {
  constructor(private readonly store: PlanStore) {}

  /** Plans up to `max` pending projects, or just `onlyProjectId`, and returns how many it planned. */
  async planPending(max: number, onlyProjectId?: string): Promise<number> {
    let planned = 0;
    while (planned < max) {
      const id = await this.store.planNextPending(
        async ({ description }) => templatePlan(description),
        onlyProjectId,
      );
      if (!id) {
        break;
      }
      planned += 1;
    }
    return planned;
  }
}
