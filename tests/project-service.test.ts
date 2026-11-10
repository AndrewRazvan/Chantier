import { describe, expect, it } from 'vitest';
import {
  ProjectService,
  type NewProject,
  type Project,
  type ProjectStore,
} from '../src/domain/project-service.js';
import type { Caller } from '../src/domain/token-service.js';

const HOMEOWNER: Caller = { id: '11111111-1111-4111-8111-111111111111', role: 'homeowner' };
const CONTRACTOR: Caller = { id: '22222222-2222-4222-8222-222222222222', role: 'contractor' };
const PROJECT_ID = '7a2e8d0f-2b1c-4d66-8b62-1d7e3a2c9f88';
const BODY = { description: 'Redo my kitchen', region: 'Laval', address: '12 rue des Érables' };

/** A store that records what reached it and which owner each lookup was scoped to. */
function fakeStore() {
  const created: NewProject[] = [];
  const lookups: { projectId: string; ownerId: string }[] = [];
  const store: ProjectStore = {
    async create(project) {
      created.push(project);
      return { id: PROJECT_ID } as Project;
    },
    async listOwned() {
      return [];
    },
    async findOwned(projectId, ownerId) {
      lookups.push({ projectId, ownerId });
      return null;
    },
  };
  return { store, created, lookups };
}

const problem = (status: number, code: string) => expect.objectContaining({ status, code });

describe('ProjectService', () => {
  it('stores a trimmed project owned by the caller', async () => {
    const { store, created } = fakeStore();
    await new ProjectService(store).create(HOMEOWNER, { ...BODY, address: '  12 rue des Érables ' });
    expect(created).toEqual([{ ownerId: HOMEOWNER.id, ...BODY }]);
  });

  it('ignores an owner id sent in the body', async () => {
    const { store, created } = fakeStore();
    await new ProjectService(store).create(HOMEOWNER, { ...BODY, ownerId: CONTRACTOR.id });
    expect(created[0]!.ownerId).toBe(HOMEOWNER.id);
  });

  it.each([
    ['a short description', { description: 'Kitchen' }],
    ['a long description', { description: 'x'.repeat(2001) }],
    ['a description that is not text', { description: ['Redo my kitchen'] }],
    ['an unknown region', { region: 'Toronto' }],
    ['a missing address', { address: undefined }],
  ])('refuses %s', async (_name, change) => {
    const { store, created } = fakeStore();
    await expect(new ProjectService(store).create(HOMEOWNER, { ...BODY, ...change })).rejects.toEqual(
      problem(422, 'validation_error'),
    );
    expect(created).toEqual([]);
  });

  it('refuses a body that is not an object', async () => {
    const { store } = fakeStore();
    await expect(new ProjectService(store).create(HOMEOWNER, null)).rejects.toEqual(
      problem(422, 'validation_error'),
    );
  });

  it('lets only homeowners create, list or read projects', async () => {
    const service = new ProjectService(fakeStore().store);
    await expect(service.create(CONTRACTOR, BODY)).rejects.toEqual(problem(403, 'forbidden'));
    await expect(service.list(CONTRACTOR)).rejects.toEqual(problem(403, 'forbidden'));
    await expect(service.find(CONTRACTOR, PROJECT_ID)).rejects.toEqual(problem(403, 'forbidden'));
  });

  it('scopes a lookup to the caller and reports a miss as not found', async () => {
    const { store, lookups } = fakeStore();
    await expect(new ProjectService(store).find(HOMEOWNER, PROJECT_ID.toUpperCase())).rejects.toEqual(
      problem(404, 'not_found'),
    );
    expect(lookups).toEqual([{ projectId: PROJECT_ID, ownerId: HOMEOWNER.id }]);
  });

  it('treats a malformed id as not found without querying', async () => {
    const { store, lookups } = fakeStore();
    await expect(new ProjectService(store).find(HOMEOWNER, "1' OR '1'='1")).rejects.toEqual(
      problem(404, 'not_found'),
    );
    expect(lookups).toEqual([]);
  });
});
