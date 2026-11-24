import { describe, expect, it } from 'vitest';
import { TRADES } from '../src/domain/catalog.js';
import { OpenAiCompatiblePlanner, SYSTEM_PROMPT } from '../src/worker/llm-planner.js';

const CONFIG = {
  baseUrl: 'https://api.groq.com/openai/v1',
  model: 'test-model',
  apiKey: 'gsk_test_secret',
  timeoutMs: 10_000,
};
const DESCRIPTION = 'Build a cedar fence around my backyard';
const PLAN = { tasks: [{ title: 'Fence posts', trade: 'landscaping' }] };

/** A completion response whose message content is `content`. */
const completion = (content: string) =>
  new Response(JSON.stringify({ choices: [{ message: { role: 'assistant', content } }] }), { status: 200 });

/** A fake fetch that answers from `replies` in order and records each request. */
function fakeFetch(...replies: (Response | Error)[]) {
  const requests: { url: string; init: RequestInit; body: any }[] = [];
  const fetchImpl = async (url: string | URL, init?: RequestInit) => {
    requests.push({ url: String(url), init: init ?? {}, body: JSON.parse(String(init?.body)) });
    const reply = replies.shift();
    if (!reply) {
      throw new Error('unexpected extra request');
    }
    if (reply instanceof Error) {
      throw reply;
    }
    return reply;
  };
  return { fetchImpl, requests };
}

function planner(fetchImpl: ReturnType<typeof fakeFetch>['fetchImpl'], config = CONFIG) {
  const sleeps: number[] = [];
  const instance = new OpenAiCompatiblePlanner(
    config,
    fetchImpl,
    async (ms) => {
      sleeps.push(ms);
    },
    () => 0,
  );
  return { instance, sleeps };
}

const timeout = () => Object.assign(new Error('The operation was aborted due to timeout'), { name: 'TimeoutError' });

describe('OpenAiCompatiblePlanner', () => {
  it('asks for JSON with the catalog trades and sends only the description', async () => {
    const { fetchImpl, requests } = fakeFetch(completion(JSON.stringify(PLAN)));
    expect(await planner(fetchImpl).instance.generate(DESCRIPTION)).toEqual(PLAN);

    const [request] = requests;
    expect(request!.url).toBe('https://api.groq.com/openai/v1/chat/completions');
    expect(request!.init.method).toBe('POST');
    expect((request!.init.headers as Record<string, string>).Authorization).toBe('Bearer gsk_test_secret');
    expect(request!.init.signal).toBeInstanceOf(AbortSignal);
    expect(request!.body).toMatchObject({ model: 'test-model', response_format: { type: 'json_object' } });
    expect(request!.body.messages).toEqual([
      { role: 'system', content: SYSTEM_PROMPT },
      { role: 'user', content: DESCRIPTION },
    ]);
    for (const trade of TRADES) {
      expect(SYSTEM_PROMPT).toContain(trade);
    }
  });

  it('accepts a base URL with a trailing slash', async () => {
    const { fetchImpl, requests } = fakeFetch(completion('{"tasks":[]}'));
    await planner(fetchImpl, { ...CONFIG, baseUrl: 'http://localhost:11434/v1/' }).instance.generate(DESCRIPTION);
    expect(requests[0]!.url).toBe('http://localhost:11434/v1/chat/completions');
  });

  it('reads a reply wrapped in a Markdown fence', async () => {
    const { fetchImpl } = fakeFetch(completion('```json\n{"tasks":[]}\n```'));
    expect(await planner(fetchImpl).instance.generate(DESCRIPTION)).toEqual({ tasks: [] });
  });

  it('retries a 503 with backoff, then returns the plan', async () => {
    const { fetchImpl, requests } = fakeFetch(
      new Response('busy', { status: 503 }),
      new Response('busy', { status: 503 }),
      completion(JSON.stringify(PLAN)),
    );
    const { instance, sleeps } = planner(fetchImpl);
    expect(await instance.generate(DESCRIPTION)).toEqual(PLAN);
    expect(requests).toHaveLength(3);
    expect(sleeps).toEqual([500, 1000]);
  });

  it('waits as long as a 429 asks, when that is short', async () => {
    const { fetchImpl } = fakeFetch(
      new Response('slow down', { status: 429, headers: { 'Retry-After': '2' } }),
      completion(JSON.stringify(PLAN)),
    );
    const { instance, sleeps } = planner(fetchImpl);
    await instance.generate(DESCRIPTION);
    expect(sleeps).toEqual([2000]);
  });

  it('gives up at once when a 429 asks for a long wait, so the template is used', async () => {
    const { fetchImpl, requests } = fakeFetch(new Response('', { status: 429, headers: { 'Retry-After': '60' } }));
    await expect(planner(fetchImpl).instance.generate(DESCRIPTION)).rejects.toThrow(/429/);
    expect(requests).toHaveLength(1);
  });

  it('does not retry a rejected key', async () => {
    const { fetchImpl, requests } = fakeFetch(new Response('{"error":"invalid api key"}', { status: 401 }));
    await expect(planner(fetchImpl).instance.generate(DESCRIPTION)).rejects.toThrow('llm answered 401');
    expect(requests).toHaveLength(1);
  });

  it('stops after three timeouts', async () => {
    const { fetchImpl, requests } = fakeFetch(timeout(), timeout(), timeout());
    await expect(planner(fetchImpl).instance.generate(DESCRIPTION)).rejects.toThrow(
      'llm timed out after 10000 ms (attempt 3)',
    );
    expect(requests).toHaveLength(3);
  });

  it('retries a dropped connection', async () => {
    const { fetchImpl } = fakeFetch(new TypeError('fetch failed'), completion(JSON.stringify(PLAN)));
    expect(await planner(fetchImpl).instance.generate(DESCRIPTION)).toEqual(PLAN);
  });

  it.each([
    ['a body that is not JSON', new Response('<html>oops</html>', { status: 200 })],
    ['no message content', new Response('{"choices":[]}', { status: 200 })],
    ['content that is not JSON', completion('Sure! Here is your plan: build a fence.')],
  ])('throws on %s', async (_, reply) => {
    const { fetchImpl } = fakeFetch(reply);
    await expect(planner(fetchImpl).instance.generate(DESCRIPTION)).rejects.toThrow(/llm/);
  });

  it('keeps the key and the reply out of its error messages', async () => {
    const { fetchImpl } = fakeFetch(new Response(`bad key gsk_test_secret for "${DESCRIPTION}"`, { status: 403 }));
    const error = await planner(fetchImpl).instance.generate(DESCRIPTION).catch((e: Error) => e);
    expect(String(error)).not.toContain('gsk_test_secret');
    expect(String(error)).not.toContain('fence');
  });
});
