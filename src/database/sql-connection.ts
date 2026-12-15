import { AsyncLocalStorage } from 'node:async_hooks';
import pg, { type PoolClient } from 'pg';

type StatementResult = { changes: number };

export const POSTGRES_WRITE_LOCK = 1083074101;

const PG_OID_INT8 = 20;
const PG_OID_TIMESTAMPTZ = 1184;
const PG_OID_JSONB = 3802;

function postgresParameters(sql: string, args: unknown[]): [string, unknown[]] {
  const values: unknown[] = [];
  let positionalIndex = 0;
  const named = args[0] as Record<string, unknown> | undefined;
  const text = sql.replace(/'(?:''|[^'])*'|"(?:[^"]|"")*"|\?|@[a-zA-Z_]\w*/g, (token) => {
    if (token === '?') values.push(args[positionalIndex++]);
    else if (token.startsWith('@')) values.push(named?.[token.slice(1)]);
    else return token;
    return '$' + values.length;
  });
  return [text, values];
}

function resolvePostgresPoolConfig(url: string): {
  readonly connectionString: string;
  readonly ssl: pg.PoolConfig['ssl'];
} {
  const envMode = process.env['PGSSLMODE']?.trim().toLowerCase();
  if (envMode === 'disable') {
    return { connectionString: url, ssl: false };
  }
  try {
    const parsed = new URL(url);
    const queryMode = parsed.searchParams.get('sslmode')?.trim().toLowerCase();
    if (queryMode === 'disable') {
      return { connectionString: url, ssl: false };
    }
    if (queryMode === 'verify-full' || queryMode === 'verify-ca') {
      return { connectionString: url, ssl: undefined };
    }
    const host = parsed.hostname.toLowerCase();
    const isLocal =
      host === 'localhost' ||
      host === '127.0.0.1' ||
      host === '::1' ||
      host === '[::1]' ||
      host === 'postgres';
    if (isLocal && !queryMode && !envMode) {
      return { connectionString: url, ssl: false };
    }
    if (queryMode === 'require' || queryMode === 'prefer') {
      parsed.searchParams.delete('sslmode');
    }
    return {
      connectionString: parsed.toString(),
      ssl: { rejectUnauthorized: false },
    };
  } catch {
    return { connectionString: url, ssl: undefined };
  }
}

export function openPostgresPool(url: string): pg.Pool {
  const { connectionString, ssl } = resolvePostgresPoolConfig(url);
  const rawMax = Number(process.env['PG_POOL_MAX']);
  const max = Number.isInteger(rawMax) && rawMax >= 1 && rawMax <= 50 ? rawMax : 5;
  return new pg.Pool({
    connectionString,
    ssl,
    max,
    connectionTimeoutMillis: 5_000,
    statement_timeout: 15_000,
    types: {
      getTypeParser(oid, format) {
        if (format === 'binary') return pg.types.getTypeParser(oid, format);
        if (oid === PG_OID_INT8) {
          return (value: string) => {
            const number = Number(value);
            if (!Number.isSafeInteger(number)) {
              throw new RangeError('PostgreSQL integer exceeds the supported range.');
            }
            return number;
          };
        }
        if (oid === PG_OID_TIMESTAMPTZ) {
          return (value: string) => new Date(value).toISOString();
        }
        if (oid === PG_OID_JSONB) {
          return (value: string) => value;
        }
        return pg.types.getTypeParser(oid, format);
      },
    },
  });
}

export class SqlConnection {
  private readonly transactionClient = new AsyncLocalStorage<PoolClient>();

  constructor(private readonly pool: pg.Pool) {}

  get inTransaction(): boolean {
    return this.transactionClient.getStore() !== undefined;
  }

  prepare<Params extends unknown[] = unknown[], Row = unknown>(sql: string) {
    return {
      get: async (...args: Params): Promise<Row | undefined> =>
        (await this.execute<Row>(sql, args, 'get')).rows[0],
      all: async (...args: Params): Promise<Row[]> =>
        (await this.execute<Row>(sql, args, 'all')).rows,
      run: async (...args: Params): Promise<StatementResult> =>
        ({ changes: (await this.execute<Row>(sql, args, 'run')).changes }),
    };
  }

  async transaction<T>(work: () => Promise<T>): Promise<T> {
    if (this.inTransaction) throw new Error('Nested database transaction.');
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const result = await this.transactionClient.run(client, work);
      await client.query('COMMIT');
      return result;
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }

  private async execute<Row>(
    sql: string,
    args: unknown[],
    _mode: 'get' | 'all' | 'run',
  ): Promise<{ rows: Row[]; changes: number }> {
    const transactionClient = this.transactionClient.getStore();
    const executor = transactionClient ?? this.pool;
    const [text, values] = postgresParameters(sql, args);
    const result = await executor.query(text, values);
    return { rows: result.rows as Row[], changes: result.rowCount ?? 0 };
  }
}
