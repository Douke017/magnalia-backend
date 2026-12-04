import { existsSync, readFileSync } from 'node:fs';
import { DEFAULT_CONFIG_VALUES } from '../common/constants/app.constants.js';
import { openSqliteDatabase } from './database.service.js';
import { runMigrations } from './migrator.js';

function resolveDatabasePath(): string {
  const fromEnv = process.env['DATABASE_PATH']?.trim();
  if (fromEnv) {
    return fromEnv;
  }

  if (existsSync('.env')) {
    const content = readFileSync('.env', 'utf8');
    for (const rawLine of content.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line || line.startsWith('#')) {
        continue;
      }
      const match = /^DATABASE_PATH\s*=\s*(.+)$/.exec(line);
      if (match?.[1]) {
        return match[1].trim().replace(/^["']|["']$/g, '');
      }
    }
  }

  return DEFAULT_CONFIG_VALUES.DATABASE_PATH;
}

function main(): void {
  const databasePath = resolveDatabasePath();
  const db = openSqliteDatabase(databasePath);
  try {
    const result = runMigrations(db);
    console.log(
      JSON.stringify({
        operacion: 'db:migrate',
        databasePath,
        aplicadas: result.applied,
        omitidas: result.skipped,
      }),
    );
  } finally {
    db.close();
  }
}

main();
