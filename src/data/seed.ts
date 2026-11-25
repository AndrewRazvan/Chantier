import type pg from 'pg';
import type { PlannedTask } from '../domain/plan-service.js';

export interface DemoContractor {
  email: string;
  companyName: string;
  trade: string;
  regions: string[];
  languages: string[];
  /** Trades offered besides the main one. */
  otherTrades: string[];
}

export interface DemoData {
  passwordHash: string;
  homeowners: string[];
  contractors: DemoContractor[];
  /** The first homeowner's ready-made project. */
  project: { description: string; region: string; address: string; tasks: PlannedTask[] };
  /** Days ahead to fill with slots, starting tomorrow. */
  days: number;
  timeZone: string;
}

export interface SeedSummary {
  users: number;
  slots: number;
  projects: number;
}

/**
 * Loads demo data. Safe to run on every start: existing rows are left alone, and a later
 * run only tops up slots so the calendar always reaches `days` ahead.
 */
export async function seedDemoData(pool: pg.Pool, data: DemoData): Promise<SeedSummary> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    let users = 0;

    const upsertUser = async (email: string, role: 'homeowner' | 'contractor') => {
      const inserted = await client.query<{ id: string }>(
        `INSERT INTO users (email, password_hash, role) VALUES ($1, $2, $3)
         ON CONFLICT ((lower(email))) DO NOTHING
         RETURNING id`,
        [email, data.passwordHash, role],
      );
      users += inserted.rowCount ?? 0;
      const { rows } = await client.query<{ id: string }>(
        `SELECT id FROM users WHERE lower(email) = lower($1)`,
        [email],
      );
      return rows[0]!.id;
    };

    const homeownerIds = [];
    for (const email of data.homeowners) {
      homeownerIds.push(await upsertUser(email, 'homeowner'));
    }

    for (const contractor of data.contractors) {
      const userId = await upsertUser(contractor.email, 'contractor');
      await client.query(
        // A database seeded before migrations 010 and 011 has these contractors with no
        // languages or other trades: fill those in, but never overwrite a list someone set.
        `INSERT INTO contractors (user_id, company_name, trade, regions, languages, other_trades)
         VALUES ($1, $2, $3, $4, $5, $6)
         ON CONFLICT (user_id) DO UPDATE SET
           languages = CASE WHEN contractors.languages = '{}' THEN EXCLUDED.languages
                            ELSE contractors.languages END,
           other_trades = CASE WHEN contractors.other_trades = '{}' THEN EXCLUDED.other_trades
                               ELSE contractors.other_trades END`,
        [
          userId,
          contractor.companyName,
          contractor.trade,
          contractor.regions,
          contractor.languages,
          contractor.otherTrades,
        ],
      );
    }

    // Weekday evenings at 17:00 and Saturday mornings at 9:00 and 10:30, local time, for
    // every demo contractor. The unique (contractor_id, starts_at) index skips existing ones.
    // `day::date + t.at` is a wall-clock time with no zone, and AT TIME ZONE then reads it as
    // local time. Without the ::date, generate_series yields UTC midnights (timestamptz), AT
    // TIME ZONE converts the other way, and every slot landed 10 hours early (17:00 at 7:00).
    const slots = await client.query(
      `INSERT INTO slots (contractor_id, starts_at, ends_at)
       SELECT c.id, (day::date + t.at) AT TIME ZONE $3,
              (day::date + t.at + interval '1 hour') AT TIME ZONE $3
       FROM contractors c
       JOIN users u ON u.id = c.user_id
       CROSS JOIN generate_series(
         (now() AT TIME ZONE $3)::date + 1,
         (now() AT TIME ZONE $3)::date + $2::int,
         interval '1 day') AS day
       JOIN (VALUES (1, time '17:00'), (2, time '17:00'), (3, time '17:00'), (4, time '17:00'),
                    (5, time '17:00'), (6, time '09:00'), (6, time '10:30')) AS t(dow, at)
         ON t.dow = extract(isodow FROM day::date)
       WHERE lower(u.email) = ANY ($1::text[])
       ON CONFLICT (contractor_id, starts_at) DO NOTHING`,
      [data.contractors.map((c) => c.email.toLowerCase()), data.days, data.timeZone],
    );

    // A ready project for the first homeowner, so booking can be shown without waiting.
    let projects = 0;
    const ownerId = homeownerIds[0];
    const hasProject = ownerId
      ? await client.query(`SELECT 1 FROM projects WHERE owner_id = $1 LIMIT 1`, [ownerId])
      : null;
    if (ownerId && hasProject?.rowCount === 0) {
      const { description, region, address, tasks } = data.project;
      const { rows } = await client.query<{ id: string }>(
        `INSERT INTO projects (owner_id, description, region, address, plan_status, plan_source)
         VALUES ($1, $2, $3, $4, 'ready', 'template') RETURNING id`,
        [ownerId, description, region, address],
      );
      await client.query(
        `INSERT INTO tasks (project_id, position, title, trade)
         SELECT $1, t.ord, t.title, t.trade
         FROM unnest($2::text[], $3::text[]) WITH ORDINALITY AS t(title, trade, ord)`,
        [rows[0]!.id, tasks.map((t) => t.title), tasks.map((t) => t.trade)],
      );
      projects = 1;
    }

    await client.query('COMMIT');
    return { users, slots: slots.rowCount ?? 0, projects };
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}
