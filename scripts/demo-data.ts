// Demo data: gives the demo homeowner a few lived-in projects, so the screens look real in a
// video or a live demo.
//
//   docker compose up            (in another terminal, with the seed run)
//   npm run demo-data
//
// Everything goes through the public API, the way the front end does it: the homeowner
// creates projects and the worker plans them, the homeowner books visits (with an
// Idempotency-Key), and the contractors confirm some of them. Safe to rerun: a project that
// already exists is reused, and a task that already has a live booking is left alone.
//
// Reads DEMO_PASSWORD from .env. DEMO_BASE_URL overrides http://localhost:3000.
import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';

const BASE_URL = process.env.DEMO_BASE_URL ?? 'http://localhost:3000';
const PASSWORD = process.env.DEMO_PASSWORD;
if (!PASSWORD) throw new Error('DEMO_PASSWORD is required (run with --env-file=.env)');

const DOMAIN = 'demo.chantier.test';
const HOMEOWNER = `homeowner@${DOMAIN}`;
// The seeded house; every project here is at the same address, as for a real homeowner.
const REGION = 'Laval';
const ADDRESS = '12 rue des Érables, Laval';
const PLAN_TIMEOUT_MS = 90_000;

interface Visit {
  /** Position of the task in the plan (0 is the first step); clamped to the plan's length. */
  step: number;
  confirm: boolean;
  note: string;
}

interface DemoProject {
  description: string;
  visits: Visit[];
}

// A finished-looking mix: one project well under way, one just started, one only planned.
const PROJECTS: DemoProject[] = [
  {
    description: 'Finish the basement with new drywall, pot lights and a fresh coat of paint',
    visits: [
      { step: 0, confirm: true, note: 'Side door is unlocked; the basement stairs are on the left.' },
      { step: 1, confirm: true, note: 'The panel is in the laundry room, next to the furnace.' },
      { step: 2, confirm: false, note: 'About 600 sq ft, one wall already framed.' },
    ],
  },
  {
    description: 'Lay a paver patio and level the backyard so the water drains away from the house',
    visits: [{ step: 0, confirm: true, note: 'Gate code is 2468. The dog is friendly.' }],
  },
  {
    description: 'Renovate the upstairs bathroom and swap the old tub for a walk-in shower',
    visits: [],
  },
];

interface Tokens {
  accessToken: string;
}
interface Task {
  id: string;
  title: string;
  trade: string;
}
interface Project {
  id: string;
  description: string;
  planStatus: 'pending' | 'ready' | 'failed';
  tasks: Task[];
}
interface Slot {
  id: string;
  startsAt: string;
  status: string;
}
interface Booking {
  id: string;
  status: string;
  task: { id: string };
}

async function api<T>(
  path: string,
  token: string | null,
  init: { method?: string; body?: unknown; headers?: Record<string, string> } = {},
): Promise<T> {
  const response = await fetch(new URL(path, BASE_URL), {
    method: init.method ?? (init.body ? 'POST' : 'GET'),
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...init.headers,
    },
    body: init.body ? JSON.stringify(init.body) : undefined,
  });
  const body = await response.json().catch(() => null);
  if (!response.ok) {
    throw new Error(`${init.method ?? 'GET'} ${path}: ${response.status} ${body?.code ?? ''} ${body?.detail ?? ''}`);
  }
  return body as T;
}

const signIn = async (email: string) =>
  (await api<Tokens>('/v1/auth/login', null, { body: { email, password: PASSWORD } })).accessToken;

/** Every trade has a seeded contractor named after it; junk removal's account is "junk". */
const contractorEmail = (trade: string) =>
  `${trade === 'junk removal' ? 'junk' : trade.replaceAll(' ', '-')}@${DOMAIN}`;

/** 8:00 to 18:00 in Montréal, so no demo visit lands at an odd hour from a test slot. */
function isDaytime(iso: string): boolean {
  const hour = Number(
    new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Montreal', hour: 'numeric', hourCycle: 'h23' }).format(
      new Date(iso),
    ),
  );
  return hour >= 8 && hour < 18;
}

async function waitForPlan(token: string, id: string): Promise<Project> {
  const deadline = Date.now() + PLAN_TIMEOUT_MS;
  for (;;) {
    const project = await api<Project>(`/v1/projects/${id}`, token);
    if (project.planStatus !== 'pending') return project;
    if (Date.now() > deadline) throw new Error(`plan for "${project.description}" is still pending; is the worker running?`);
    await sleep(1000);
  }
}

async function main() {
  const homeowner = await signIn(HOMEOWNER);
  const { projects: existing } = await api<{ projects: Project[] }>('/v1/projects', homeowner);
  const contractorTokens = new Map<string, string>();
  let slotPick = 0;

  for (const demo of PROJECTS) {
    let project = existing.find((p) => p.description === demo.description);
    if (project) {
      console.log(`= ${demo.description}`);
    } else {
      project = await api<Project>('/v1/projects', homeowner, {
        body: { description: demo.description, region: REGION, address: ADDRESS },
      });
      console.log(`+ ${demo.description}`);
    }
    project = await waitForPlan(homeowner, project.id);
    if (project.planStatus === 'failed') {
      console.log('  plan failed; no visits booked');
      continue;
    }
    console.log(`  plan: ${project.tasks.map((t) => t.trade).join(', ')}`);

    const { bookings } = await api<{ bookings: Booking[] }>('/v1/bookings', homeowner);
    const live = new Set(
      bookings
        .filter((b) => b.status === 'pending_confirmation' || b.status === 'confirmed')
        .map((b) => b.task.id),
    );

    for (const visit of demo.visits) {
      const task = project.tasks[Math.min(visit.step, project.tasks.length - 1)]!;
      if (live.has(task.id)) {
        console.log(`  = ${task.title}: already booked`);
        continue;
      }
      const email = contractorEmail(task.trade);
      let contractor = contractorTokens.get(email);
      if (!contractor) {
        contractor = await signIn(email);
        contractorTokens.set(email, contractor);
      }
      // The contractor's own calendar (next 14 days); only open times can be booked.
      const { slots } = await api<{ slots: Slot[] }>('/v1/contractors/me/slots', contractor);
      // Skip the first day and spread the visits over the next two weeks, so the calendars
      // show a realistic week and the nearest times stay free for the live booking.
      const tomorrow = Date.now() + 24 * 60 * 60 * 1000;
      const later = slots.filter(
        (s) => s.status === 'open' && Date.parse(s.startsAt) > tomorrow && isDaytime(s.startsAt),
      );
      const slot = later[Math.min(2 + slotPick * 3, later.length - 1)];
      slotPick += 1;
      if (!slot) {
        console.log(`  ! ${task.title}: ${email} has no open time; run npm run seed to top up slots`);
        continue;
      }
      const booking = await api<Booking>('/v1/bookings', homeowner, {
        body: { slotId: slot.id, projectId: project.id, taskId: task.id, note: visit.note },
        headers: { 'Idempotency-Key': randomUUID() },
      });
      if (visit.confirm) {
        await api<Booking>(`/v1/bookings/${booking.id}/confirm`, contractor, { method: 'POST' });
      }
      live.add(task.id);
      console.log(`  + ${task.title}: ${email}, ${slot.startsAt}, ${visit.confirm ? 'confirmed' : 'waiting for the contractor'}`);
    }
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
