import type pg from 'pg';
import type { ContractorProfile, ProfileChanges } from '../domain/contractor-profile.js';
import type {
  Contractor,
  ContractorQuery,
  ContractorStore,
} from '../domain/contractor-service.js';
import { PROFILE_COLUMNS, toProfile, type ProfileRow } from './auth-repository.js';

interface ContractorRow {
  id: string;
  company_name: string;
  trade: string;
  other_trades: string[];
  regions: string[];
  languages: string[];
}

const toContractor = (row: ContractorRow): Contractor => ({
  id: row.id,
  name: row.company_name,
  trade: row.trade,
  trades: [row.trade, ...row.other_trades],
  regions: row.regions,
  languages: row.languages,
});

export class ContractorRepository implements ContractorStore {
  constructor(private readonly pool: pg.Pool) {}

  /** A null filter matches every row. Only public profile columns are selected. */
  async search({ trade, region, language, limit }: ContractorQuery): Promise<Contractor[]> {
    const { rows } = await this.pool.query<ContractorRow>(
      `SELECT id, company_name, trade, other_trades, regions, languages
       FROM contractors
       WHERE ($1::text IS NULL OR trade = $1 OR $1 = ANY (other_trades))
         AND ($2::text IS NULL OR $2 = ANY (regions))
         AND ($3::text IS NULL OR $3 = ANY (languages))
       ORDER BY company_name, id
       LIMIT $4`,
      [trade, region, language, limit],
    );
    return rows.map(toContractor);
  }

  /**
   * One statement. The CTE locks the row (FOR UPDATE), so two changes sent at once run one
   * after the other and the second sees the first's trades; without the lock it could pick
   * a main trade from a snapshot the first had already changed.
   *
   * With new trades, the main trade stays if it is still listed, and otherwise becomes the
   * first one listed; every other listed trade goes to other_trades, in the order given.
   * A null parameter leaves that list as it was.
   */
  async updateProfile(userId: string, changes: ProfileChanges): Promise<ContractorProfile | null> {
    const { rows } = await this.pool.query<ProfileRow>(
      `WITH current AS (
         SELECT id, trade FROM contractors WHERE user_id = $1 FOR UPDATE
       ), next AS (
         SELECT id,
                CASE WHEN $2::text[] IS NULL OR trade = ANY ($2::text[]) THEN trade
                     ELSE ($2::text[])[1] END AS main
         FROM current
       )
       UPDATE contractors c SET
         trade = next.main,
         other_trades = CASE WHEN $2::text[] IS NULL THEN c.other_trades
           ELSE ARRAY(SELECT t FROM unnest($2::text[]) WITH ORDINALITY AS u(t, o)
                      WHERE t <> next.main ORDER BY o) END,
         regions = COALESCE($3::text[], c.regions),
         languages = COALESCE($4::text[], c.languages)
       FROM next
       WHERE c.id = next.id
       RETURNING ${PROFILE_COLUMNS.split(', ').map((column) => `c.${column}`).join(', ')}`,
      [userId, changes.trades ?? null, changes.regions ?? null, changes.languages ?? null],
    );
    return rows[0] ? toProfile(rows[0]) : null;
  }
}
