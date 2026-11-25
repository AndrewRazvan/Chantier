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
import { Contract } from './conformance/contract.js';
import { createTestTokens, noRateLimit } from './support.js';

// Needs a migrated Postgres, like the other integration tests.
const url = process.env.TEST_DATABASE_URL;
const EMAIL_DOMAIN = 'contractors-test.chantier.invalid';

describe.skipIf(!url)('GET /v1/contractors against Postgres', async () => {
  const db = createDatabase(url ?? '');
  const tokens = await createTestTokens();
  const app = createApp({
    db,
    logger: pino({ level: 'silent' }),
    authService: {} as AuthService,
    tokens,
    contractorService: new ContractorService(new ContractorRepository(db.pool)),
    bookingService: {} as BookingService,
    projectService: {} as ProjectService,
    slotService: {} as SlotService,
    rateLimiter: noRateLimit,
  });

  // A tag in every company name keeps this run's rows apart from seed data.
  const tag = randomUUID().slice(0, 8);
  const ids: Record<string, string> = {};

  const userIds: Record<string, string> = {};

  /** Inserts without languages or other trades, the way code written before 010 and 011 does. */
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
    userIds[key] = user.rows[0]!.id;
  }

  beforeAll(async () => {
    await addContractor('lavalPlumber', 'B Plomberie', 'plumbing', ['Laval', 'Montréal']);
    await addContractor('otherLavalPlumber', 'A Plomberie', 'plumbing', ['Laval']);
    await addContractor('quebecPlumber', 'C Plomberie', 'plumbing', ['Québec']);
    await addContractor('lavalElectrician', 'D Électricité', 'electrical', ['Laval']);
    await db.pool.query(`UPDATE contractors SET languages = '{fr,en}' WHERE id = $1`, [ids.lavalPlumber]);
    await db.pool.query(`UPDATE contractors SET languages = '{fr,es}' WHERE id = $1`, [ids.quebecPlumber]);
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
      {
        id: ids.lavalElectrician,
        name: `D Électricité ${tag}`,
        trade: 'electrical',
        trades: ['electrical'],
        regions: ['Laval'],
        languages: [],
      },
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

  describe('languages (0.3.0)', () => {
    const contract = Contract.load('openapi/openapi.yaml');

    it('filters by language, and a contractor who has not said matches no language', async () => {
      const res = await search({ trade: 'plumbing', language: 'fr', limit: '100' });
      expect(ours(res.body).map((c) => c.id)).toEqual([ids.lavalPlumber, ids.quebecPlumber]);
      const spanish = await search({ trade: 'plumbing', language: 'es', limit: '100' });
      expect(ours(spanish.body).map((c) => c.id)).toEqual([ids.quebecPlumber]);
    });

    it('combines the language filter with trade and region', async () => {
      const res = await search({ trade: 'plumbing', region: 'Laval', language: 'en', limit: '100' });
      expect(ours(res.body).map((c) => c.id)).toEqual([ids.lavalPlumber]);
    });

    it('gives a 0.2.0 client the same contractors as before, plus a field it can ignore', async () => {
      // The request an old client sends has no language parameter.
      const res = await search({ trade: 'plumbing', limit: '100' });
      expect(ours(res.body).map((c) => c.id)).toEqual([
        ids.otherLavalPlumber,
        ids.lavalPlumber,
        ids.quebecPlumber,
      ]);
      const { languages, trades, ...asBefore } = ours(res.body)[1]!;
      expect(languages).toEqual(['fr', 'en']);
      expect(trades).toEqual(['plumbing']);
      expect(asBefore).toEqual({
        id: ids.lavalPlumber,
        name: `B Plomberie ${tag}`,
        trade: 'plumbing',
        regions: ['Laval', 'Montréal'],
      });
      // The 0.2.0 Contractor schema did not list languages, and did not forbid extra fields.
      expect(contract.check('get', '/v1/contractors', res.status, res.headers['content-type'] ?? '', res.body)).toEqual([]);
    });

    it.each(['FR', 'french', '1', ''])('rejects language=%j with 422', async (language) => {
      const res = await search({ language });
      expect(res.status).toBe(422);
      expect(res.body.code).toBe('validation_error');
    });
  });

  describe('several trades (0.4.0)', () => {
    const contract = Contract.load('openapi/openapi.yaml');
    const asContractor = async (key: string) =>
      tokens.issueAccessToken({ id: userIds[key]!, role: 'contractor' });
    const patch = async (token: string | null, body: unknown) => {
      let req = request(app).patch('/v1/contractors/me');
      if (token) req = req.set('Authorization', `Bearer ${token}`);
      const res = await req.send(body as object);
      expect(contract.check('patch', '/v1/contractors/me', res.status, res.headers['content-type'] ?? '', res.body)).toEqual([]);
      return res;
    };

    it('finds a contractor by a trade they offer besides their main one', async () => {
      await addContractor('multi', 'E Gypse', 'drywall', ['Laval']);
      await db.pool.query(`UPDATE contractors SET other_trades = '{painting}' WHERE id = $1`, [ids.multi]);
      const res = await search({ trade: 'painting', region: 'Laval', limit: '100' });
      expect(ours(res.body)).toEqual([
        expect.objectContaining({ id: ids.multi, trade: 'drywall', trades: ['drywall', 'painting'] }),
      ]);
      // A search by the main trade finds them as before.
      expect(ours((await search({ trade: 'drywall', limit: '100' })).body).map((c) => c.id)).toEqual([ids.multi]);
    });

    it('lets a contractor change their own trades, keeping the main one while it is listed', async () => {
      await addContractor('editor', 'F Peinture', 'painting', ['Laval']);
      const token = await asContractor('editor');
      const res = await patch(token, { trades: ['finishing', 'painting'] });
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({ trade: 'painting', trades: ['painting', 'finishing'], regions: ['Laval'] });
    });

    it('makes the first listed trade the main one when the old main one is dropped', async () => {
      await addContractor('switcher', 'G Plomberie', 'plumbing', ['Laval']);
      const res = await patch(await asContractor('switcher'), { trades: ['electrical', 'drywall'] });
      expect(res.body).toMatchObject({ trade: 'electrical', trades: ['electrical', 'drywall'] });
      expect(ours((await search({ trade: 'plumbing', limit: '100' })).body).map((c) => c.id)).not.toContain(ids.switcher);
    });

    it('changes regions and languages, and leaves fields that were not sent alone', async () => {
      await addContractor('mover', 'H Paysage', 'landscaping', ['Laval']);
      const res = await patch(await asContractor('mover'), { regions: ['Québec', 'Laval'], languages: ['fr'] });
      expect(res.body).toMatchObject({ trade: 'landscaping', trades: ['landscaping'], regions: ['Québec', 'Laval'], languages: ['fr'] });
    });

    it('never touches another contractor', async () => {
      await addContractor('bystander', 'I Nettoyage', 'cleaning', ['Laval']);
      await addContractor('actor', 'J Nettoyage', 'cleaning', ['Laval']);
      await patch(await asContractor('actor'), { trades: ['junk removal'], regions: ['Longueuil'] });
      const { rows } = await db.pool.query(`SELECT trade, other_trades, regions FROM contractors WHERE id = $1`, [ids.bystander]);
      expect(rows[0]).toEqual({ trade: 'cleaning', other_trades: [], regions: ['Laval'] });
    });

    it('applies two changes sent at once one after the other, never breaking the trade rules', async () => {
      await addContractor('racer', 'K Électro', 'electrical', ['Laval']);
      const token = await asContractor('racer');
      const results = await Promise.all([
        patch(token, { trades: ['plumbing', 'drywall'] }),
        patch(token, { trades: ['drywall', 'electrical'] }),
      ]);
      expect(results.map((r) => r.status)).toEqual([200, 200]);
      const { rows } = await db.pool.query(`SELECT trade, other_trades FROM contractors WHERE id = $1`, [ids.racer]);
      // Whichever ran last decided; the main trade is never repeated among the others.
      expect(rows[0].other_trades).not.toContain(rows[0].trade);
      expect([['plumbing', ['drywall']], ['drywall', ['electrical']], ['electrical', ['drywall']], ['drywall', []]]).toContainEqual([rows[0].trade, rows[0].other_trades]);
    });

    it('refuses homeowners, anonymous callers and bad changes', async () => {
      const homeowner = await tokens.issueAccessToken({ id: randomUUID(), role: 'homeowner' });
      expect((await patch(homeowner, { trades: ['painting'] })).status).toBe(403);
      expect((await patch(null, { trades: ['painting'] })).status).toBe(401);
      await addContractor('strict', 'L Finition', 'finishing', ['Laval']);
      const token = await asContractor('strict');
      for (const body of [{}, { trades: [] }, { trades: ['roofing'] }, { companyName: 'Renamed' }]) {
        expect((await patch(token, body)).status).toBe(422);
      }
    });
  });

  it('answers a bad filter with a 422 problem', async () => {
    const res = await search({ trade: "plumbing' OR 1=1 --" });
    expect(res.status).toBe(422);
    expect(res.type).toBe('application/problem+json');
    expect(res.body.code).toBe('validation_error');
  });
});
