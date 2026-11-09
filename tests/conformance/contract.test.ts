import { describe, expect, it } from 'vitest';
import { Contract } from './contract.js';

// A tiny contract, so these tests exercise the checker rather than our real API.
const contract = new Contract({
  openapi: '3.1.0',
  paths: {
    '/things/{id}': {
      get: {
        responses: {
          '200': {
            content: {
              'application/json': { schema: { $ref: '#/components/schemas/Thing' } },
            },
          },
          '404': { $ref: '#/components/responses/Problem' },
        },
      },
    },
    '/things': {
      post: { responses: { '204': { description: 'No body.' } } },
    },
  },
  components: {
    responses: {
      Problem: {
        content: {
          'application/problem+json': {
            schema: {
              type: 'object',
              required: ['code'],
              properties: { code: { type: 'string' } },
            },
          },
        },
      },
    },
    schemas: {
      Thing: {
        type: 'object',
        required: ['id', 'createdAt'],
        properties: {
          id: { type: 'string', format: 'uuid' },
          createdAt: { type: 'string', format: 'date-time' },
          owner: { oneOf: [{ type: 'string' }, { type: 'null' }] },
        },
      },
    },
  },
});

const ID = '6f1d7c9e-1a0b-4c55-9a51-0c6d2f1b8e77';
const thing = { id: ID, createdAt: '2026-11-08T12:00:00Z', owner: null };
const json = 'application/json; charset=utf-8';

describe('contract checker', () => {
  it('accepts a documented response that matches its schema', () => {
    expect(contract.check('get', '/things/{id}', 200, json, thing)).toEqual([]);
  });

  it('allows fields the contract does not mention', () => {
    expect(contract.check('get', '/things/{id}', 200, json, { ...thing, extra: 1 })).toEqual([]);
  });

  it('follows response $refs', () => {
    const problems = contract.check('get', '/things/{id}', 404, 'application/problem+json', {
      code: 'not_found',
    });
    expect(problems).toEqual([]);
  });

  it('reports a missing required field', () => {
    const { createdAt: _, ...partial } = thing;
    expect(contract.check('get', '/things/{id}', 200, json, partial).join()).toMatch(/createdAt/);
  });

  it('reports a wrong format', () => {
    const problems = contract.check('get', '/things/{id}', 200, json, { ...thing, id: 'nope' });
    expect(problems.join()).toMatch(/uuid/);
  });

  it('reports a status the contract does not document', () => {
    expect(contract.check('get', '/things/{id}', 500, json, {}).join()).toMatch(/500/);
  });

  it('reports the wrong media type', () => {
    expect(contract.check('get', '/things/{id}', 404, json, { code: 'x' }).join()).toMatch(
      /application\/json/,
    );
  });

  it('reports an operation the contract does not have', () => {
    expect(contract.check('delete', '/things/{id}', 204, '', undefined).join()).toMatch(
      /not in the contract/,
    );
  });

  it('accepts an empty response where no body is documented', () => {
    expect(contract.check('post', '/things', 204, '', undefined)).toEqual([]);
  });

  it('lists every operation', () => {
    expect(contract.operations()).toEqual(['GET /things/{id}', 'POST /things']);
  });
});
