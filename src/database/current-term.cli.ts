import 'dotenv/config';
import { setCurrentTerm, TermNotFoundCliError } from './current-term.js';
import { readPostgresUrl } from './postgres-migrator.js';
import { openPostgresPool, SqlConnection } from './sql-connection.js';

async function run(): Promise<void> {
  const [command, value, ...rest] = process.argv.slice(2);
  if (rest.length || (command !== '--periodo' || !value?.trim()) &&
      (command !== '--ninguno' || value !== undefined)) {
    throw new Error('Uso: npm run db:semestre-vigente -- --periodo <PERIODO> | --ninguno');
  }

  const pool = openPostgresPool(readPostgresUrl());
  try {
    const result = await setCurrentTerm(new SqlConnection(pool), command === '--ninguno' ? null : value!);
    process.stdout.write(JSON.stringify({ operation: 'db:current-term', vigente: result.vigente }) + '\n');
  } finally {
    await pool.end();
  }
}

run().catch((error: unknown) => {
  const reason = error instanceof TermNotFoundCliError
    ? error.message
    : typeof error === 'object' && error !== null && 'code' in error
      ? String(error.code)
      : error instanceof Error ? error.message : 'unexpected_error';
  process.stderr.write(JSON.stringify({ operation: 'db:current-term', event: 'update_failed', reason }) + '\n');
  process.exitCode = 1;
});
