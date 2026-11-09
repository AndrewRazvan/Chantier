import type pg from 'pg';
import type {
  Contractor,
  ContractorQuery,
  ContractorStore,
} from '../domain/contractor-service.js';

interface ContractorRow {
  id: string;
  company_name: string;
  trade: string;
  regions: string[];
}

const toContractor = (row: ContractorRow): Contractor => ({
  id: row.id,
  name: row.company_name,
  trade: row.trade,
  regions: row.regions,
});

export class ContractorRepository implements ContractorStore {
  constructor(private readonly pool: pg.Pool) {}

  /** A null filter matches every row. Only public profile columns are selected. */
  async search({ trade, region, limit }: ContractorQuery): Promise<Contractor[]> {
    const { rows } = await this.pool.query<ContractorRow>(
      `SELECT id, company_name, trade, regions
       FROM contractors
       WHERE ($1::text IS NULL OR trade = $1)
         AND ($2::text IS NULL OR $2 = ANY (regions))
       ORDER BY company_name, id
       LIMIT $3`,
      [trade, region, limit],
    );
    return rows.map(toContractor);
  }
}
