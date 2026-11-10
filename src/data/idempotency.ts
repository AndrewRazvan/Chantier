import type pg from 'pg';

export interface StoredResponse {
  requestHash: string;
  body: unknown;
}

/**
 * Records the key as taken inside the caller's open transaction. Returns null when this
 * request now owns the key, or the earlier request's stored response.
 *
 * If another open transaction inserted the same key, Postgres blocks the INSERT until it
 * ends. If it committed, the row exists (0 rows inserted) and its response is replayed;
 * if it rolled back, the INSERT goes through and this request does the work.
 */
export async function claimIdempotencyKey(
  client: pg.PoolClient,
  callerId: string,
  key: string,
  requestHash: string,
): Promise<StoredResponse | null> {
  const inserted = await client.query(
    `INSERT INTO idempotency_keys (caller_id, key, request_hash) VALUES ($1, $2, $3)
     ON CONFLICT (caller_id, key) DO NOTHING`,
    [callerId, key, requestHash],
  );
  if (inserted.rowCount === 1) {
    return null;
  }
  const { rows } = await client.query<{ request_hash: string; response_body: unknown }>(
    `SELECT request_hash, response_body FROM idempotency_keys WHERE caller_id = $1 AND key = $2`,
    [callerId, key],
  );
  return { requestHash: rows[0]!.request_hash, body: rows[0]!.response_body };
}

/** Stores the response in the same transaction as the work, so both commit or neither does. */
export async function saveIdempotentResponse(
  client: pg.PoolClient,
  callerId: string,
  key: string,
  status: number,
  body: unknown,
): Promise<void> {
  await client.query(
    `UPDATE idempotency_keys SET response_status = $3, response_body = $4::jsonb
     WHERE caller_id = $1 AND key = $2`,
    [callerId, key, status, JSON.stringify(body)],
  );
}
