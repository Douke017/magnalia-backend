import { existsSync, readFileSync } from 'node:fs';
import { DEFAULT_CONFIG_VALUES } from '../common/constants/app.constants.js';
import { openSqliteDatabase } from './database.service.js';
import { seedDemoData } from './seed.js';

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
    const hasSchema = db
      .prepare(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'paralelo'",
      )
      .get();
    if (!hasSchema) {
      throw new Error(
        'La base de datos no esta migrada. Ejecute primero: npm run db:migrate',
      );
    }

    const summary = seedDemoData(db);
    console.log(
      JSON.stringify({
        operacion: 'db:seed',
        databasePath,
        totales: summary,
      }),
    );
  } finally {
    db.close();
  }
}

main();
