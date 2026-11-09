import { randomUUID } from 'node:crypto';
import { afterAll, describe, expect, it } from 'vitest';
import { createDatabase } from '../src/data/db.js';

// Proves the database refuses bad states on its own, without any application code.
const url = process.env.TEST_DATABASE_URL;
const EMAIL_DOMAIN = 'schema-test.chantier.invalid';
const UNIQUE_VIOLATION = '23505';
const FOREIGN_KEY_VIOLATION = '23503';
const CHECK_VIOLATION = '23514';

describe.skipIf(!url)('schema invariants', () => {
  const db = createDatabase(url ?? '');
  const one = async (sql: string, params: unknown[] = []) =>
    (await db.pool.query(sql, params)).rows[0] as { id: string };

  afterAll(async () => {
    await db.pool.query(`DELETE FROM users WHERE email LIKE $1`, [`%@${EMAIL_DOMAIN}`]);
    await db.close();
  });

  const newUser = (role: string) =>
    one(`INSERT INTO users (email, password_hash, role) VALUES ($1, 'x', $2) RETURNING id`, [
      `${randomUUID()}@${EMAIL_DOMAIN}`,
      role,
    ]);

  const newProject = (ownerId: string) =>
    one(
      `INSERT INTO projects (owner_id, description, region, address)
       VALUES ($1, 'job', 'Laval', '1 rue Test') RETURNING id`,
      [ownerId],
    );

  const newTask = (projectId: string, position = 1) =>
    one(
      `INSERT INTO tasks (project_id, position, title, trade)
       VALUES ($1, $2, 'Step', 'plumbing') RETURNING id`,
      [projectId, position],
    );

  const newSlot = (contractorId: string, hour = 10) =>
    one(
      `INSERT INTO slots (contractor_id, starts_at, ends_at)
       VALUES ($1, make_timestamptz(2030, 1, 15, $2, 0, 0, 'UTC'),
               make_timestamptz(2030, 1, 15, $2 + 1, 0, 0, 'UTC'))
       RETURNING id`,
      [contractorId, hour],
    );

  const book = (slotId: string, projectId: string, taskId: string, homeownerId: string) =>
    one(
      `INSERT INTO bookings (slot_id, project_id, task_id, homeowner_id, hold_expires_at)
       VALUES ($1, $2, $3, $4, now() + interval '24 hours') RETURNING id`,
      [slotId, projectId, taskId, homeownerId],
    );

  async function setup() {
    const homeowner = await newUser('homeowner');
    const contractorUser = await newUser('contractor');
    const contractor = await one(
      `INSERT INTO contractors (user_id, company_name, trade, regions)
       VALUES ($1, 'Test Co', 'plumbing', ARRAY['Laval']) RETURNING id`,
      [contractorUser.id],
    );
    const project = await newProject(homeowner.id);
    const task = await newTask(project.id);
    return { homeowner, contractor, project, task, slot: await newSlot(contractor.id) };
  }

  it('refuses a second live booking on one slot', async () => {
    const { homeowner, project, task, slot } = await setup();
    await book(slot.id, project.id, task.id, homeowner.id);
    const otherTask = await newTask(project.id, 2);
    await expect(book(slot.id, project.id, otherTask.id, homeowner.id)).rejects.toMatchObject({
      code: UNIQUE_VIOLATION,
    });
  });

  it('allows rebooking a slot once the booking is no longer live', async () => {
    const { homeowner, project, task, slot } = await setup();
    const first = await book(slot.id, project.id, task.id, homeowner.id);
    await db.pool.query(`UPDATE bookings SET status = 'declined' WHERE id = $1`, [first.id]);
    await expect(book(slot.id, project.id, task.id, homeowner.id)).resolves.toBeTruthy();
  });

  it('refuses a second live booking for one task', async () => {
    const { homeowner, contractor, project, task, slot } = await setup();
    await book(slot.id, project.id, task.id, homeowner.id);
    const otherSlot = await newSlot(contractor.id, 12);
    await expect(book(otherSlot.id, project.id, task.id, homeowner.id)).rejects.toMatchObject({
      code: UNIQUE_VIOLATION,
    });
  });

  it("refuses a booking that pairs a project with another project's task", async () => {
    const { homeowner, project, slot } = await setup();
    const otherProject = await newProject(homeowner.id);
    const foreignTask = await newTask(otherProject.id);
    await expect(book(slot.id, project.id, foreignTask.id, homeowner.id)).rejects.toMatchObject({
      code: FOREIGN_KEY_VIOLATION,
    });
  });

  it('refuses a slot that ends before it starts', async () => {
    const { contractor } = await setup();
    await expect(
      db.pool.query(
        `INSERT INTO slots (contractor_id, starts_at, ends_at)
         VALUES ($1, '2030-02-01T11:00Z', '2030-02-01T10:00Z')`,
        [contractor.id],
      ),
    ).rejects.toMatchObject({ code: CHECK_VIOLATION });
  });

  it('refuses two slots at the same time for one contractor', async () => {
    const { contractor } = await setup();
    await expect(newSlot(contractor.id)).rejects.toMatchObject({ code: UNIQUE_VIOLATION });
  });
});
