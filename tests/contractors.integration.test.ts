import { randomUUID } from 'node:crypto';
import { pino } from 'pino';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ContractorRepository } from '../src/data/contractor-repository.js';
import { createDatabase } from '../src/data/db.js';
import type { AuthService } from '../src/domain/auth-service.js';
import type { BookingService } from '../src/domain/booking-service.js';
import { ContractorService, type Contractor } from '../src/domain/contractor-service.js';
import type { ProjectService } from '../src/domain/project-service.js';
import type { SlotService } from '../src/domain/slot-service.js';
import { createApp } from '../src/interface/app.js';
import { createTestTokens, noRateLimit } from './support.js';

// Needs a migrated Postgres, like the other integration tests.
const url = process.env.TEST_DATABASE_URL;
const EMAIL_DOMAIN = 'contractors-test.chantier.invalid';

describe.skipIf(!url)('GET /v1/contractors against Postgres', async () => {
  const db = createDatabase(url ?? '');
  const app = createApp({
    db,
    logger: pino({ level: 'silent' }),
    authService: {} as AuthService,
    tokens: await createTestTokens(),
    contractorService: new ContractorService(new ContractorRepository(db.pool)),
    bookingService: {} as BookingService,
    projectService: {} as ProjectService,
    slotService: {} as SlotService,
    rateLimiter: noRateLimit,
  });

  // A tag in every company name keeps this run's rows apart from seed data.
  const tag = randomUUID().slice(0, 8);
  const ids: Record<string, string> = {};

  async function addContractor(key: string, name: string, trade: string, regions: string[]) {
    const user = await db.pool.query<{ id: string }>(
      `INSERT INTO users (email, password_hash, role) VALUES ($1, 'x', 'contractor') RETURNING id`,
      [`${randomUUID()}@${EMAIL_DOMAIN}`],
    );
    const row = await db.pool.query<{ id: string }>(
      `INSERT INTO contractors (user_id, company_name, trade, regions)
       VALUES ($1, $2, $3, $4) RETURNING id`,
      [user.rows[0]!.id, `${name} ${tag}`, trade, regions],
    );
    ids[key] = row.rows[0]!.id;
  }

  beforeAll(async () => {
    await addContractor('lavalPlumber', 'B Plomberie', 'plumbing', ['Laval', 'Montréal']);
    await addContractor('otherLavalPlumber', 'A Plomberie', 'plumbing', ['Laval']);
    await addContractor('quebecPlumber', 'C Plomberie', 'plumbing', ['Québec']);
    await addContractor('lavalElectrician', 'D Électricité', 'electrical', ['Laval']);
  });

  afterAll(async () => {
    await db.pool.query(`DELETE FROM users WHERE email LIKE $1`, [`%@${EMAIL_DOMAIN}`]);
    await db.close();
  });

  const search = (query: Record<string, string>) =>
    request(app).get('/v1/contractors').query(query);
  const ours = (body: { contractors: Contractor[] }) =>
    body.contractors.filter((c) => c.name.endsWith(tag));

  it('returns only contractors with the trade who serve the region', async () => {
    const res = await search({ trade: 'plumbing', region: 'Laval', limit: '100' });
    expect(res.status).toBe(200);
    expect(ours(res.body).map((c) => c.id)).toEqual([ids.otherLavalPlumber, ids.lavalPlumber]);
    for (const contractor of res.body.contractors as Contractor[]) {
      expect(contractor.trade).toBe('plumbing');
      expect(contractor.regions).toContain('Laval');
    }
  });

  it('exposes only the public profile fields', async () => {
    const res = await search({ trade: 'electrical', region: 'Laval', limit: '100' });
    expect(ours(res.body)).toEqual([
      { id: ids.lavalElectrician, name: `D Électricité ${tag}`, trade: 'electrical', regions: ['Laval'] },
    ]);
  });

  it('orders results by name', async () => {
    const res = await search({ trade: 'plumbing', limit: '100' });
    expect(ours(res.body).map((c) => c.id)).toEqual([
      ids.otherLavalPlumber,
      ids.lavalPlumber,
      ids.quebecPlumber,
    ]);
  });

  it('caps the number of results', async () => {
    const res = await search({ limit: '1' });
    expect(res.status).toBe(200);
    expect(res.body.contractors).toHaveLength(1);
  });

  it('needs no token', async () => {
    expect((await search({})).status).toBe(200);
  });

  it('answers a bad filter with a 422 problem', async () => {
    const res = await search({ trade: "plumbing' OR 1=1 --" });
    expect(res.status).toBe(422);
    expect(res.type).toBe('application/problem+json');
    expect(res.body.code).toBe('validation_error');
  });
});
