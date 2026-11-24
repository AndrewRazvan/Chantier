import { TRADES } from './catalog.js';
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

/**
 * How long a claimed project stays invisible to other workers. Longer than the slowest LLM
 * call with its retries, so a slow call is not planned twice; short enough that a crashed
 * worker's project is picked up again soon.
 */
export const PLAN_LEASE_MS = 2 * 60 * 1000;

export interface PlanStore {
  /**
   * Leases one pending project that no other worker holds a live lease on, and commits.
   * Returns null when none is waiting. `onlyProjectId` limits it to one project.
   */
  claimNextPending(now: Date, leaseUntil: Date, onlyProjectId?: string): Promise<PendingProject | null>;
  /**
   * Writes the tasks and the outcome in one transaction, only if the project is still
   * pending. False when another worker saved it first.
   */
  savePlan(projectId: string, plan: PlanResult): Promise<boolean>;
}

/**
 * Asks a language model for a plan. Returns whatever the model said, parsed from JSON but
 * otherwise untrusted: `validateLlmPlan` decides whether it is usable.
 */
export interface PlanGenerator {
  generate(description: string): Promise<unknown>;
}

/** What happened to one project, for the worker's logs. Never includes the description. */
export interface PlanOutcome {
  projectId: string;
  status: PlanResult['status'];
  source: PlanSource | null;
  /** Why the LLM plan was not used, when a generator is configured and it was not. */
  llmRejected?: string;
  saved: boolean;
}

export const MAX_PLAN_TASKS = 8;
const MAX_TITLE_LENGTH = 80;
const CONTROL_CHARACTERS = /[\u0000-\u001f\u007f]/;

export type LlmPlanCheck = { ok: true; tasks: PlannedTask[] } | { ok: false; reason: string };

/**
 * The model's output is untrusted input, like a request body. It is used only if it is
 * exactly `{ "tasks": [{ "title", "trade" }, ...] }` with 1 to 8 tasks, short one-line
 * titles and trades from the catalog. Anything else is rejected whole, never patched up.
 * The worst a confused or manipulated model can do is produce a wrong but valid plan.
 */
export function validateLlmPlan(raw: unknown): LlmPlanCheck {
  if (typeof raw !== 'object' || raw === null || !Array.isArray((raw as { tasks?: unknown }).tasks)) {
    return { ok: false, reason: 'not an object with a tasks array' };
  }
  const items = (raw as { tasks: unknown[] }).tasks;
  if (items.length === 0) {
    return { ok: false, reason: 'no tasks' };
  }
  if (items.length > MAX_PLAN_TASKS) {
    return { ok: false, reason: `more than ${MAX_PLAN_TASKS} tasks` };
  }

  const tasks: PlannedTask[] = [];
  for (const [index, item] of items.entries()) {
    const { title, trade } = (item ?? {}) as { title?: unknown; trade?: unknown };
    if (typeof title !== 'string' || typeof trade !== 'string') {
      return { ok: false, reason: `task ${index + 1} needs a string title and trade` };
    }
    const cleanTitle = title.trim().replace(/\s+/g, ' ');
    if (cleanTitle.length === 0 || cleanTitle.length > MAX_TITLE_LENGTH || CONTROL_CHARACTERS.test(title.trim())) {
      return { ok: false, reason: `task ${index + 1} has an unusable title` };
    }
    const cleanTrade = trade.trim().toLowerCase();
    if (!TRADES.includes(cleanTrade)) {
      // The model's text is not echoed into logs: it can contain anything.
      return { ok: false, reason: `task ${index + 1} has a trade outside the catalog` };
    }
    tasks.push({ title: cleanTitle, trade: cleanTrade });
  }
  return { ok: true, tasks };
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
 * Runs in the worker, never in a request. With a generator configured it tries the LLM
 * first and falls back to `templatePlan` when the call fails or its plan is rejected.
 * Without one it uses the templates only.
 *
 * The model is called with no transaction open: the project is leased first, so the row
 * lock and the database connection are not held for the seconds a model call can take.
 */
export class PlanService {
  constructor(
    private readonly store: PlanStore,
    private readonly generator?: PlanGenerator,
    private readonly onOutcome: (outcome: PlanOutcome) => void = () => undefined,
    private readonly now: () => Date = () => new Date(),
  ) {}

  /** Plans up to `max` pending projects, or just `onlyProjectId`, and returns how many it planned. */
  async planPending(max: number, onlyProjectId?: string): Promise<number> {
    let planned = 0;
    while (planned < max) {
      const now = this.now();
      const project = await this.store.claimNextPending(
        now,
        new Date(now.getTime() + PLAN_LEASE_MS),
        onlyProjectId,
      );
      if (!project) {
        break;
      }
      const { plan, llmRejected } = await this.decide(project.description);
      const saved = await this.store.savePlan(project.id, plan);
      this.onOutcome({
        projectId: project.id,
        status: plan.status,
        source: plan.status === 'ready' ? plan.source : null,
        ...(llmRejected ? { llmRejected } : {}),
        saved,
      });
      planned += 1;
    }
    return planned;
  }

  private async decide(description: string): Promise<{ plan: PlanResult; llmRejected?: string }> {
    if (!this.generator) {
      return { plan: templatePlan(description) };
    }
    let llmRejected: string;
    try {
      const check = validateLlmPlan(await this.generator.generate(description));
      if (check.ok) {
        return { plan: { status: 'ready', source: 'llm', tasks: check.tasks } };
      }
      llmRejected = `invalid plan: ${check.reason}`;
    } catch (error) {
      llmRejected = `call failed: ${error instanceof Error ? error.message : 'unknown error'}`;
    }
    return { plan: templatePlan(description), llmRejected };
  }
}
