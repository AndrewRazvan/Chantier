import type pg from 'pg';
import type {
  AuthStore,
  ContractorProfile,
  NewRefreshToken,
  UserRecord,
} from '../domain/auth-service.js';
import type { Caller, Role } from '../domain/token-service.js';

const UNIQUE_VIOLATION = '23505';

interface UserRow {
  id: string;
  email: string;
  password_hash: string;
  role: Role;
}

const toUser = (row: UserRow): UserRecord => ({
  id: row.id,
  email: row.email,
  passwordHash: row.password_hash,
  role: row.role,
});

export interface ProfileRow {
  company_name: string;
  trade: string;
  other_trades: string[];
  regions: string[];
  languages: string[];
}

export const PROFILE_COLUMNS = 'company_name, trade, other_trades, regions, languages';

/** The API shows one `trades` list, main trade first; the table keeps the others apart. */
export const toProfile = (row: ProfileRow): ContractorProfile => ({
  companyName: row.company_name,
  trade: row.trade,
  trades: [row.trade, ...row.other_trades],
  regions: row.regions,
  languages: row.languages,
});

export class AuthRepository implements AuthStore {
  constructor(private readonly pool: pg.Pool) {}

  async createUser(
    email: string,
    passwordHash: string,
    role: Role,
    contractor: ContractorProfile | null,
  ): Promise<UserRecord | null> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const { rows } = await client.query<UserRow>(
        `INSERT INTO users (email, password_hash, role) VALUES ($1, $2, $3)
         RETURNING id, email, password_hash, role`,
        [email, passwordHash, role],
      );
      const user = toUser(rows[0]!);
      if (contractor) {
        await client.query(
          `INSERT INTO contractors (user_id, company_name, trade, other_trades, regions, languages)
           VALUES ($1, $2, $3, $4, $5, $6)`,
          [
            user.id,
            contractor.companyName,
            contractor.trade,
            contractor.trades.filter((trade) => trade !== contractor.trade),
            contractor.regions,
            contractor.languages,
          ],
        );
      }
      await client.query('COMMIT');
      return user;
    } catch (error) {
      await client.query('ROLLBACK');
      if ((error as { code?: string }).code === UNIQUE_VIOLATION) {
        return null;
      }
      throw error;
    } finally {
      client.release();
    }
  }

  async findContractorProfile(userId: string): Promise<ContractorProfile | null> {
    const { rows } = await this.pool.query<ProfileRow>(
      `SELECT ${PROFILE_COLUMNS} FROM contractors WHERE user_id = $1`,
      [userId],
    );
    return rows[0] ? toProfile(rows[0]) : null;
  }

  async findUserByEmail(email: string): Promise<UserRecord | null> {
    const { rows } = await this.pool.query<UserRow>(
      `SELECT id, email, password_hash, role FROM users WHERE lower(email) = lower($1)`,
      [email],
    );
    return rows[0] ? toUser(rows[0]) : null;
  }

  async saveRefreshToken(userId: string, familyId: string, token: NewRefreshToken): Promise<void> {
    await this.pool.query(
      `INSERT INTO refresh_tokens (token_hash, user_id, family_id, expires_at)
       VALUES ($1, $2, $3, $4)`,
      [token.tokenHash, userId, familyId, token.expiresAt],
    );
  }

  async rotateRefreshToken(
    tokenHash: string,
    replacement: NewRefreshToken,
  ): Promise<Caller | null> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');

      // One conditional UPDATE, so two simultaneous refreshes cannot both spend this token.
      const claimed = await client.query<{ user_id: string; family_id: string }>(
        `UPDATE refresh_tokens SET revoked_at = now()
         WHERE token_hash = $1 AND revoked_at IS NULL AND expires_at > now()
         RETURNING user_id, family_id`,
        [tokenHash],
      );

      const token = claimed.rows[0];
      if (!token) {
        // An already-spent token coming back suggests theft, so end that whole session.
        await client.query(
          `UPDATE refresh_tokens SET revoked_at = now()
           WHERE revoked_at IS NULL AND family_id IN (
             SELECT family_id FROM refresh_tokens
             WHERE token_hash = $1 AND revoked_at IS NOT NULL
           )`,
          [tokenHash],
        );
        await client.query('COMMIT');
        return null;
      }

      await client.query(
        `INSERT INTO refresh_tokens (token_hash, user_id, family_id, expires_at)
         VALUES ($1, $2, $3, $4)`,
        [replacement.tokenHash, token.user_id, token.family_id, replacement.expiresAt],
      );
      const user = await client.query<{ role: Role }>(`SELECT role FROM users WHERE id = $1`, [
        token.user_id,
      ]);
      await client.query('COMMIT');
      return { id: token.user_id, role: user.rows[0]!.role };
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }
}
