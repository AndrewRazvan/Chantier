// Conformance run: calls a running service and checks every response against
// openapi/openapi.yaml. It never imports the server's code.
//
//   docker compose up --build        (in another terminal)
//   npm run conformance
//
// CONFORMANCE_BASE_URL overrides the default http://localhost:3000.
// Each run registers two throwaway accounts with a random email.
import { randomUUID } from 'node:crypto';
import { Contract } from './contract.js';

const BASE_URL = process.env.CONFORMANCE_BASE_URL ?? 'http://localhost:3000';
const PASSWORD = 'conformance password';
const contract = Contract.load('openapi/openapi.yaml');
const exercised = new Set<string>();

interface Request {
  method?: string;
  /** The contract's path template, such as `/v1/bookings/{bookingId}`. */
  path: string;
  params?: Record<string, string>;
  query?: Record<string, string>;
  body?: unknown;
  rawBody?: string;
  token?: string;
  headers?: Record<string, string>;
}

interface Reply {
  status: number;
  /** Already checked against the contract, so checks may read it freely. */
  body: any;
  headers: Headers;
}

/** Sends one request and fails unless the response matches the contract. */
async function call({ method = 'get', path, params = {}, query = {}, ...rest }: Request) {
  const url = new URL(
    path.replace(/\{(\w+)\}/g, (_, name: string) => encodeURIComponent(params[name] ?? '')),
    BASE_URL,
  );
  Object.entries(query).forEach(([key, value]) => url.searchParams.set(key, value));

  const hasBody = rest.body !== undefined || rest.rawBody !== undefined;
  const response = await fetch(url, {
    method: method.toUpperCase(),
    headers: {
      ...(hasBody ? { 'Content-Type': 'application/json' } : {}),
      ...(rest.token ? { Authorization: `Bearer ${rest.token}` } : {}),
      ...rest.headers,
    },
    body: rest.rawBody ?? (rest.body === undefined ? undefined : JSON.stringify(rest.body)),
  });

  const text = await response.text();
  const body: unknown = text ? JSON.parse(text) : undefined;
  exercised.add(`${method.toUpperCase()} ${path}`);
  const contentType = response.headers.get('content-type') ?? '';
  const problems = contract.check(method, path, response.status, contentType, body);
  if (problems.length > 0) {
    throw new Error(problems.join('\n        '));
  }
  return { status: response.status, body, headers: response.headers } as Reply;
}

function expectStatus(reply: Reply, status: number, code?: string): void {
  if (reply.status !== status || (code && reply.body?.code !== code)) {
    const got = reply.body?.code ? `${reply.status} ${reply.body.code}` : reply.status;
    throw new Error(`expected ${status}${code ? ` ${code}` : ''}, got ${got}`);
  }
}

function expectTrue(condition: boolean, message: string): void {
  if (!condition) {
    throw new Error(message);
  }
}

let checks = 0;
let failed = 0;

async function check(name: string, run: () => Promise<void>): Promise<void> {
  checks += 1;
  try {
    await run();
    console.log(`  PASS  ${name}`);
  } catch (error) {
    failed += 1;
    console.log(`  FAIL  ${name}\n        ${(error as Error).message}`);
  }
}

// State shared by later checks.
const tag = randomUUID().slice(0, 8);
const homeowner = { email: `homeowner-${tag}@conformance.chantier.invalid`, token: '', refresh: '' };
const contractor = { email: `contractor-${tag}@conformance.chantier.invalid`, token: '' };
const companyName = `Conformance ${tag}`;
const flow = { projectId: '', taskId: '', slotId: '', contractorId: '' };
const HOUR = 60 * 60 * 1000;

async function operations() {
  await check('GET /healthz reports liveness', async () => {
    expectStatus(await call({ path: '/healthz' }), 200);
  });
  await check('GET /readyz reports readiness', async () => {
    expectStatus(await call({ path: '/readyz' }), 200);
  });
  await check('GET /.well-known/jwks.json publishes signing keys', async () => {
    expectStatus(await call({ path: '/.well-known/jwks.json' }), 200);
  });
}

async function auth() {
  const register = (body: object) => call({ method: 'post', path: '/v1/auth/register', body });
  const login = (email: string, password = PASSWORD) =>
    call({ method: 'post', path: '/v1/auth/login', body: { email, password } });

  await check('register creates a homeowner', async () => {
    expectStatus(await register({ email: homeowner.email, password: PASSWORD, role: 'homeowner' }), 201);
  });
  await check('register creates a contractor with a profile', async () => {
    const profile = { companyName, trade: 'plumbing', regions: ['Laval'] };
    const reply = await register({
      email: contractor.email,
      password: PASSWORD,
      role: 'contractor',
      contractor: profile,
    });
    expectStatus(reply, 201);
  });
  await check('register refuses a taken email with 409', async () => {
    const reply = await register({ email: homeowner.email, password: PASSWORD, role: 'homeowner' });
    expectStatus(reply, 409, 'email_taken');
  });
  await check('register refuses a short password with 422', async () => {
    const reply = await register({ email: `x-${tag}@conformance.chantier.invalid`, password: 'short', role: 'homeowner' });
    expectStatus(reply, 422, 'validation_error');
  });
  await check('register answers malformed JSON with 400', async () => {
    const reply = await call({ method: 'post', path: '/v1/auth/register', rawBody: '{"email":' });
    expectStatus(reply, 400, 'malformed_json');
  });
  await check('login returns tokens', async () => {
    const reply = await login(homeowner.email);
    expectStatus(reply, 200);
    homeowner.token = reply.body.accessToken;
    homeowner.refresh = reply.body.refreshToken;
    const other = await login(contractor.email);
    expectStatus(other, 200);
    contractor.token = other.body.accessToken;
  });
  await check('login refuses a wrong password with 401', async () => {
    expectStatus(await login(homeowner.email, 'wrong password!'), 401, 'invalid_credentials');
  });
  await check('refresh swaps a refresh token once', async () => {
    const refresh = () =>
      call({ method: 'post', path: '/v1/auth/refresh', body: { refreshToken: homeowner.refresh } });
    expectStatus(await refresh(), 200);
    expectStatus(await refresh(), 401, 'invalid_refresh_token');
  });
  await check('GET /v1/me describes each role', async () => {
    const own = await call({ path: '/v1/me', token: homeowner.token });
    expectStatus(own, 200);
    expectTrue(own.body.role === 'homeowner' && own.body.contractor === null, 'homeowner shape');
    const pro = await call({ path: '/v1/me', token: contractor.token });
    expectStatus(pro, 200);
    expectTrue(pro.body.contractor?.companyName === companyName, 'contractor profile missing');
  });
  await check('GET /v1/me refuses a missing token with 401', async () => {
    expectStatus(await call({ path: '/v1/me' }), 401, 'invalid_token');
  });
}

async function contractors() {
  const search = (query: Record<string, string>) => call({ path: '/v1/contractors', query });

  await check('GET /v1/contractors lists contractors without a token', async () => {
    expectStatus(await search({}), 200);
  });
  await check('GET /v1/contractors filters by trade and region', async () => {
    const reply = await search({ trade: 'plumbing', region: 'Laval', limit: '100' });
    expectStatus(reply, 200);
    const found: { name: string; trade: string; regions: string[] }[] = reply.body.contractors;
    expectTrue(
      found.every((c) => c.trade === 'plumbing' && c.regions.includes('Laval')),
      'a result does not match the filters',
    );
    expectTrue(
      found.some((c) => c.name === companyName),
      'the contractor registered by this run is missing',
    );
  });
  await check('GET /v1/contractors honours limit', async () => {
    const reply = await search({ limit: '1' });
    expectStatus(reply, 200);
    expectTrue(reply.body.contractors.length <= 1, 'more results than the limit');
  });
  await check('GET /v1/contractors refuses an unknown trade with 422', async () => {
    expectStatus(await search({ trade: 'astrology' }), 422, 'validation_error');
  });
  await check('GET /v1/contractors refuses an out-of-range limit with 422', async () => {
    expectStatus(await search({ limit: '0' }), 422, 'validation_error');
  });
  await check('GET /v1/contractors filters by language (0.3.0)', async () => {
    const reply = await search({ language: 'fr' });
    expectStatus(reply, 200);
    expectTrue(
      reply.body.contractors.every((c: { languages?: string[] }) => c.languages?.includes('fr')),
      'a contractor without fr came back',
    );
  });
  await check('GET /v1/contractors refuses a malformed language with 422', async () => {
    expectStatus(await search({ language: 'French' }), 422, 'validation_error');
  });

  // Plumbing stays the main trade, so the booking flow below still matches.
  const patchProfile = (token: string, body: unknown) =>
    call({ method: 'patch', path: '/v1/contractors/me', token, body });
  await check('PATCH /v1/contractors/me adds a second trade (0.4.0)', async () => {
    const reply = await patchProfile(contractor.token, { trades: ['plumbing', 'drywall'] });
    expectStatus(reply, 200);
    expectTrue(reply.body.trade === 'plumbing' && reply.body.trades.join() === 'plumbing,drywall', 'trades not saved');
  });
  await check('GET /v1/contractors finds the contractor by their second trade', async () => {
    const reply = await search({ trade: 'drywall', region: 'Laval', limit: '100' });
    expectTrue(reply.body.contractors.some((c: { name: string }) => c.name === companyName), 'not found by drywall');
  });
  await check('PATCH /v1/contractors/me refuses a homeowner with 403', async () => {
    expectStatus(await patchProfile(homeowner.token, { trades: ['drywall'] }), 403, 'forbidden');
  });
  await check('PATCH /v1/contractors/me refuses an unknown trade with 422', async () => {
    expectStatus(await patchProfile(contractor.token, { trades: ['roofing'] }), 422, 'validation_error');
  });
}

async function projects() {
  const create = (token: string | undefined, body: object) =>
    call({ method: 'post', path: '/v1/projects', token, body });
  const getProject = (projectId: string, token: string) =>
    call({ path: '/v1/projects/{projectId}', params: { projectId }, token });
  const description = 'Redo my kitchen and move the sink to the island';

  await check('POST /v1/projects answers 202 with a pending plan', async () => {
    const reply = await create(homeowner.token, { description, region: 'Laval', address: '1 rue Conformance' });
    expectStatus(reply, 202);
    expectTrue(reply.body.planStatus === 'pending' && reply.body.tasks.length === 0, 'not pending');
    flow.projectId = reply.body.id;
  });
  await check('the worker writes the plan; GET /v1/projects/{projectId} shows it', async () => {
    // The worker polls every few seconds, so this waits for it rather than for the request.
    let reply = await getProject(flow.projectId, homeowner.token);
    for (let tries = 0; reply.body.planStatus === 'pending' && tries < 30; tries += 1) {
      await new Promise((resolve) => setTimeout(resolve, 500));
      reply = await getProject(flow.projectId, homeowner.token);
    }
    expectStatus(reply, 200);
    expectTrue(reply.body.planStatus === 'ready', `plan is ${reply.body.planStatus}; is the worker running?`);
    const plumbing = reply.body.tasks.find((task: { trade: string }) => task.trade === 'plumbing');
    expectTrue(Boolean(plumbing), 'the kitchen plan has no plumbing task');
    flow.taskId = plumbing.id;
  });
  await check('GET /v1/projects lists the caller’s projects', async () => {
    const reply = await call({ path: '/v1/projects', token: homeowner.token });
    expectStatus(reply, 200);
    expectTrue(reply.body.projects.some((p: { id: string }) => p.id === flow.projectId), 'project missing');
  });
  await check('GET /v1/projects/{projectId} refuses a contractor with 403', async () => {
    expectStatus(await getProject(flow.projectId, contractor.token), 403, 'forbidden');
  });
  await check('GET /v1/projects/{projectId} answers an unknown project with 404', async () => {
    expectStatus(await getProject(randomUUID(), homeowner.token), 404, 'not_found');
  });
  await check('POST /v1/projects refuses an unknown region with 422', async () => {
    const reply = await create(homeowner.token, { description, region: 'Toronto', address: '1 rue Conformance' });
    expectStatus(reply, 422, 'validation_error');
  });
}

async function slots() {
  const start = new Date(Math.ceil(Date.now() / HOUR) * HOUR + 72 * HOUR);
  const body = { startsAt: start.toISOString(), endsAt: new Date(start.getTime() + HOUR).toISOString() };
  const key = randomUUID();
  const publish = (token: string, headers: Record<string, string>) =>
    call({ method: 'post', path: '/v1/contractors/me/slots', token, headers, body });
  const day = { to: new Date(start.getTime() + 24 * HOUR).toISOString() };

  await check('POST /v1/contractors/me/slots publishes an open slot', async () => {
    const reply = await publish(contractor.token, { 'Idempotency-Key': key });
    expectStatus(reply, 201);
    flow.slotId = reply.body.id;
    flow.contractorId = reply.body.contractorId;
  });
  await check('POST /v1/contractors/me/slots replays a retry with the same key', async () => {
    const reply = await publish(contractor.token, { 'Idempotency-Key': key });
    expectStatus(reply, 201);
    expectTrue(reply.body.id === flow.slotId, 'the retry created a second slot');
  });
  await check('POST /v1/contractors/me/slots refuses a second slot at that time with 409', async () => {
    expectStatus(await publish(contractor.token, { 'Idempotency-Key': randomUUID() }), 409, 'slot_exists');
  });
  await check('POST /v1/contractors/me/slots refuses a homeowner with 403', async () => {
    expectStatus(await publish(homeowner.token, { 'Idempotency-Key': randomUUID() }), 403, 'forbidden');
  });
  await check('GET /v1/contractors/{contractorId}/slots lists open slots without a token', async () => {
    const reply = await call({
      path: '/v1/contractors/{contractorId}/slots',
      params: { contractorId: flow.contractorId },
      query: day,
    });
    expectStatus(reply, 200);
    expectTrue(reply.body.slots.some((s: { id: string }) => s.id === flow.slotId), 'slot missing');
  });
  await check('GET /v1/contractors/{contractorId}/slots refuses a 60-day range with 422', async () => {
    const reply = await call({
      path: '/v1/contractors/{contractorId}/slots',
      params: { contractorId: flow.contractorId },
      query: { from: start.toISOString(), to: new Date(start.getTime() + 60 * 24 * HOUR).toISOString() },
    });
    expectStatus(reply, 422, 'validation_error');
  });
  await check('GET /v1/contractors/me/slots lists the caller’s slots', async () => {
    const reply = await call({ path: '/v1/contractors/me/slots', token: contractor.token, query: day });
    expectStatus(reply, 200);
    expectTrue(reply.body.slots.some((s: { id: string }) => s.id === flow.slotId), 'slot missing');
  });
}

/** The main workflow end to end: book the published slot for the planned task, then confirm. */
async function bookingFlow() {
  let bookingId = '';
  await check('POST /v1/bookings holds the slot for the planned task', async () => {
    const reply = await call({
      method: 'post',
      path: '/v1/bookings',
      token: homeowner.token,
      headers: { 'Idempotency-Key': randomUUID() },
      body: { slotId: flow.slotId, projectId: flow.projectId, taskId: flow.taskId },
    });
    expectStatus(reply, 201);
    bookingId = reply.body.id;
  });
  await check('the held slot leaves the public list', async () => {
    const reply = await call({
      path: '/v1/contractors/{contractorId}/slots',
      params: { contractorId: flow.contractorId },
    });
    expectTrue(!reply.body.slots.some((s: { id: string }) => s.id === flow.slotId), 'held slot still listed');
  });
  await check('POST /v1/bookings/{bookingId}/confirm confirms it', async () => {
    const reply = await call({
      method: 'post',
      path: '/v1/bookings/{bookingId}/confirm',
      params: { bookingId },
      token: contractor.token,
    });
    expectStatus(reply, 200);
    expectTrue(reply.body.status === 'confirmed', 'not confirmed');
  });
  await check('GET /v1/bookings lists it for the homeowner and the contractor', async () => {
    for (const token of [homeowner.token, contractor.token]) {
      const reply = await call({ path: '/v1/bookings', token });
      expectStatus(reply, 200);
      expectTrue(reply.body.bookings.some((b: { id: string }) => b.id === bookingId), 'booking missing');
    }
  });
  await check('GET /v1/bookings filters by status', async () => {
    const reply = await call({ path: '/v1/bookings', query: { status: 'pending_confirmation' }, token: contractor.token });
    expectStatus(reply, 200);
    expectTrue(reply.body.bookings.every((b: { status: string }) => b.status === 'pending_confirmation'), 'filter ignored');
  });
}

// Refusals only; bookingFlow() exercises the successful responses.
async function bookings() {
  const unknownId = randomUUID();
  const body = { slotId: unknownId, projectId: unknownId, taskId: unknownId };
  const book = (token: string | undefined, headers: Record<string, string> = {}) =>
    call({ method: 'post', path: '/v1/bookings', token, headers, body });
  const key = { 'Idempotency-Key': randomUUID() };

  await check('POST /v1/bookings refuses a missing token with 401', async () => {
    expectStatus(await book(undefined, key), 401, 'invalid_token');
  });
  await check('POST /v1/bookings refuses a contractor with 403', async () => {
    expectStatus(await book(contractor.token, key), 403, 'forbidden');
  });
  await check('POST /v1/bookings refuses a missing Idempotency-Key with 422', async () => {
    expectStatus(await book(homeowner.token), 422, 'validation_error');
  });
  await check('POST /v1/bookings answers an unknown project with 404', async () => {
    expectStatus(await book(homeowner.token, key), 404, 'not_found');
  });
  await check('GET /v1/bookings/{bookingId} answers an unknown booking with 404', async () => {
    const reply = await call({
      path: '/v1/bookings/{bookingId}',
      params: { bookingId: unknownId },
      token: homeowner.token,
    });
    expectStatus(reply, 404, 'not_found');
  });
  for (const action of ['confirm', 'decline']) {
    const path = `/v1/bookings/{bookingId}/${action}`;
    await check(`POST ${path} refuses a homeowner with 403`, async () => {
      const reply = await call({ method: 'post', path, params: { bookingId: unknownId }, token: homeowner.token });
      expectStatus(reply, 403, 'forbidden');
    });
    await check(`POST ${path} answers an unknown booking with 404`, async () => {
      const reply = await call({ method: 'post', path, params: { bookingId: unknownId }, token: contractor.token });
      expectStatus(reply, 404, 'not_found');
    });
  }
}

// Runs last: it uses up the homeowner's buckets. Each attempt is refused after the limiter
// (422 or 404), so it spends a token without creating anything.
async function rateLimits() {
  const attempts = {
    '/v1/projects': () => call({ method: 'post', path: '/v1/projects', token: homeowner.token, body: {} }),
    '/v1/bookings': () =>
      call({
        method: 'post',
        path: '/v1/bookings',
        token: homeowner.token,
        headers: { 'Idempotency-Key': randomUUID() },
        body: { slotId: randomUUID(), projectId: randomUUID(), taskId: randomUUID() },
      }),
  };
  for (const [path, attempt] of Object.entries(attempts)) {
    await check(`POST ${path} answers 429 rate_limited with Retry-After once the bucket is empty`, async () => {
      let reply = await attempt();
      for (let sent = 1; reply.status !== 429 && sent < 100; sent++) {
        reply = await attempt();
      }
      expectStatus(reply, 429, 'rate_limited');
      const retryAfter = Number(reply.headers.get('retry-after'));
      expectTrue(Number.isInteger(retryAfter) && retryAfter >= 1, `bad Retry-After: ${retryAfter}`);
    });
  }
}

console.log(`Conformance run against ${BASE_URL}`);
await operations();
await auth();
await contractors();
await projects();
await slots();
await bookings();
await bookingFlow();
await rateLimits();

const missing = contract.operations().filter((operation) => !exercised.has(operation));
console.log(`\n${checks - failed}/${checks} checks passed`);
if (missing.length > 0) {
  console.log(`Not exercised yet (${missing.length}):\n  ${missing.join('\n  ')}`);
}
process.exit(failed > 0 ? 1 : 0);
