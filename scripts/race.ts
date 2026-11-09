// Race demo: 50 homeowners press "Book" on the same contractor slot at the same moment.
//
//   docker compose up --build        (in another terminal)
//   npm run race
//
// 1. The naive way, read the slot, check it is open, then write. Run in a scratch schema
//    with the real columns but none of the indexes, so nothing else stops a double booking.
// 2. The real POST /v1/bookings on the running service: one 201 and 49 409s.
// 3. A double click: one homeowner sends the same request 8 times with one Idempotency-Key.
//
// Reads DATABASE_URL from .env. Projects, tasks and slots are inserted straight into the
// database until their endpoints exist. RACE_BASE_URL overrides http://localhost:3000.
// Everything the run creates is deleted at the end.
import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import pg from 'pg';

const BASE_URL = process.env.RACE_BASE_URL ?? 'http://localhost:3000';
const HOMEOWNERS = 50;
const CLICKS = 8;
const NAIVE_DELAY_MS = 100;
const EMAIL_DOMAIN = 'race.chantier.invalid';
const PASSWORD = 'race demo password';

if (!process.env.DATABASE_URL) {
  throw new Error('DATABASE_URL is required');
}
const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: HOMEOWNERS + 5 });
const tag = randomUUID().slice(0, 8);
let failed = false;

function report(label: string, ok: boolean): void {
  console.log(`   ${ok ? 'PASS' : 'FAIL'}  ${label}`);
  failed ||= !ok;
}

function tally(statuses: string[]): string {
  const counts = new Map<string, number>();
  statuses.forEach((status) => counts.set(status, (counts.get(status) ?? 0) + 1));
  return [...counts].map(([status, count]) => `${count} x ${status}`).join(', ');
}

async function api(path: string, init: { body?: object; token?: string; key?: string } = {}) {
  const response = await fetch(new URL(path, BASE_URL), {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(init.token ? { Authorization: `Bearer ${init.token}` } : {}),
      ...(init.key ? { 'Idempotency-Key': init.key } : {}),
    },
    body: JSON.stringify(init.body ?? {}),
  });
  return { response, body: (await response.json()) as Record<string, any> };
}

async function signedUpUser(role: 'homeowner' | 'contractor', contractor?: object) {
  const email = `${role}-${randomUUID()}@${EMAIL_DOMAIN}`;
  const created = await api('/v1/auth/register', { body: { email, password: PASSWORD, role, contractor } });
  if (created.response.status !== 201) {
    throw new Error(`register failed: ${created.response.status} ${created.body.code}`);
  }
  const session = await api('/v1/auth/login', { body: { email, password: PASSWORD } });
  return { id: created.body.id as string, token: session.body.accessToken as string };
}

async function newProjectTask(ownerId: string) {
  const project = await pool.query<{ id: string }>(
    `INSERT INTO projects (owner_id, description, region, address)
     VALUES ($1, 'Redo the kitchen wiring', 'Laval', '1 rue de la Course') RETURNING id`,
    [ownerId],
  );
  const task = await pool.query<{ id: string }>(
    `INSERT INTO tasks (project_id, position, title, trade)
     VALUES ($1, 1, 'Electrical rough-in', 'electrical') RETURNING id`,
    [project.rows[0]!.id],
  );
  return { projectId: project.rows[0]!.id, taskId: task.rows[0]!.id };
}

async function newSlot(contractorId: string, daysAhead: number) {
  const { rows } = await pool.query<{ id: string }>(
    `INSERT INTO slots (contractor_id, starts_at, ends_at)
     VALUES ($1, date_trunc('hour', now()) + make_interval(days => $2),
                 date_trunc('hour', now()) + make_interval(days => $2, hours => 1))
     RETURNING id`,
    [contractorId, daysAhead],
  );
  return rows[0]!.id;
}

async function liveBookings(table: string, slotId: string) {
  const { rows } = await pool.query<{ total: number }>(
    `SELECT count(*)::int AS total FROM ${table}
     WHERE slot_id = $1 AND status IN ('pending_confirmation', 'confirmed')`,
    [slotId],
  );
  return rows[0]!.total;
}

/** What POST /bookings would do if it read the status, checked it, then wrote. */
async function naiveBook(schema: string, slotId: string): Promise<string> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const { rows } = await client.query<{ status: string }>(
      `SELECT status FROM ${schema}.slots WHERE id = $1`,
      [slotId],
    );
    if (rows[0]!.status !== 'open') {
      await client.query('ROLLBACK');
      return '409 slot_unavailable';
    }
    await sleep(NAIVE_DELAY_MS); // A slow request; every rival reads "open" meanwhile.
    await client.query(`UPDATE ${schema}.slots SET status = 'held' WHERE id = $1`, [slotId]);
    await client.query(
      `INSERT INTO ${schema}.bookings (slot_id, project_id, task_id, homeowner_id, hold_expires_at)
       VALUES ($1, gen_random_uuid(), gen_random_uuid(), gen_random_uuid(), now() + interval '24 hours')`,
      [slotId],
    );
    await client.query('COMMIT');
    return '201 Created';
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

async function naiveRace() {
  console.log(`\n1. Naive read-then-write, ${HOMEOWNERS} requests at once, no unique index`);
  const schema = `race_naive_${tag}`;
  await pool.query(`CREATE SCHEMA ${schema}`);
  try {
    // LIKE copies columns, defaults and checks but no indexes, so no backstop.
    await pool.query(`CREATE TABLE ${schema}.slots (LIKE public.slots INCLUDING DEFAULTS INCLUDING CONSTRAINTS)`);
    await pool.query(`CREATE TABLE ${schema}.bookings (LIKE public.bookings INCLUDING DEFAULTS INCLUDING CONSTRAINTS)`);
    const { rows } = await pool.query<{ id: string }>(
      `INSERT INTO ${schema}.slots (contractor_id, starts_at, ends_at)
       VALUES (gen_random_uuid(), now() + interval '2 days', now() + interval '2 days 1 hour')
       RETURNING id`,
    );
    const slotId = rows[0]!.id;

    const results = await Promise.all(Array.from({ length: HOMEOWNERS }, () => naiveBook(schema, slotId)));
    const bookings = await liveBookings(`${schema}.bookings`, slotId);
    console.log(`   responses: ${tally(results)}`);
    console.log(`   live bookings on the one slot: ${bookings}`);
    report(`the race is reproduced: ${bookings} homeowners hold the same slot`, bookings > 1);
  } finally {
    await pool.query(`DROP SCHEMA ${schema} CASCADE`);
  }
}

async function realRace() {
  console.log(`\n2. POST /v1/bookings on ${BASE_URL}, ${HOMEOWNERS} homeowners at once`);
  const contractor = await signedUpUser('contractor', {
    companyName: `Électricité Course ${tag}`,
    trade: 'electrical',
    regions: ['Laval'],
  });
  const { rows } = await pool.query<{ id: string }>(`SELECT id FROM contractors WHERE user_id = $1`, [
    contractor.id,
  ]);
  const contractorId = rows[0]!.id;
  const slotId = await newSlot(contractorId, 2);

  const homeowners = await Promise.all(
    Array.from({ length: HOMEOWNERS }, async () => {
      const homeowner = await signedUpUser('homeowner');
      return { ...homeowner, body: { slotId, ...(await newProjectTask(homeowner.id)) } };
    }),
  );

  const replies = await Promise.all(
    homeowners.map((h) => api('/v1/bookings', { body: h.body, token: h.token, key: randomUUID() })),
  );
  const statuses = replies.map(({ response, body }) =>
    response.status === 201 ? '201 Created' : `${response.status} ${body.code}`,
  );
  const bookings = await liveBookings('bookings', slotId);
  const slot = await pool.query<{ status: string }>(`SELECT status FROM slots WHERE id = $1`, [slotId]);
  console.log(`   responses: ${tally(statuses)}`);
  console.log(`   live bookings on the slot: ${bookings}, slot status: ${slot.rows[0]!.status}`);
  report('exactly one 201', statuses.filter((s) => s === '201 Created').length === 1);
  report(
    `${HOMEOWNERS - 1} x 409 slot_unavailable`,
    statuses.filter((s) => s === '409 slot_unavailable').length === HOMEOWNERS - 1,
  );
  report('one live booking in the database', bookings === 1);
  return contractorId;
}

async function doubleClick(contractorId: string) {
  console.log(`\n3. Double click: one homeowner sends the same request ${CLICKS} times with one key`);
  const homeowner = await signedUpUser('homeowner');
  const body = { slotId: await newSlot(contractorId, 3), ...(await newProjectTask(homeowner.id)) };
  const key = randomUUID();

  const replies = await Promise.all(
    Array.from({ length: CLICKS }, () => api('/v1/bookings', { body, token: homeowner.token, key })),
  );
  const ids = new Set(replies.map(({ body: booking }) => booking.id));
  const replayed = replies.filter(({ response }) => response.headers.get('idempotency-replayed')).length;
  const bookings = await liveBookings('bookings', body.slotId);
  console.log(`   responses: ${tally(replies.map(({ response }) => String(response.status)))}`);
  console.log(`   distinct booking ids: ${ids.size}, replayed: ${replayed}, live bookings: ${bookings}`);
  report('every click gets the same booking', replies.every((r) => r.response.status === 201) && ids.size === 1);
  report('one live booking in the database', bookings === 1);
}

console.log(`Race demo (run ${tag})`);
try {
  await naiveRace();
  await doubleClick(await realRace());
} finally {
  await pool.query(`DELETE FROM users WHERE email LIKE $1`, [`%@${EMAIL_DOMAIN}`]);
  await pool.end();
}
console.log(failed ? '\nSome checks failed.' : '\nAll checks passed.');
process.exit(failed ? 1 : 0);
