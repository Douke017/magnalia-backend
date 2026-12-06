import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parse as parseDotenv } from 'dotenv';
import { DEFAULT_CONFIG_VALUES } from '../common/constants/app.constants.js';

export const DATABASE_PATH_BLANK_ERROR =
  'Configuracion invalida: DATABASE_PATH no puede estar vacio o contener solo espacios.';

export interface ResolveDatabasePathOptions {
  readonly env?: Record<string, unknown>;
  readonly envFilePath?: string;
}

export function resolveDatabasePathFromEnv(
  env: Record<string, unknown>,
): string {
  if ('DATABASE_PATH' in env && env['DATABASE_PATH'] !== undefined) {
    if (typeof env['DATABASE_PATH'] !== 'string') {
      throw new Error(DATABASE_PATH_BLANK_ERROR);
    }
    const trimmed = env['DATABASE_PATH'].trim();
    if (trimmed.length === 0) {
      throw new Error(DATABASE_PATH_BLANK_ERROR);
    }
    return trimmed;
  }

  return DEFAULT_CONFIG_VALUES.DATABASE_PATH;
}

export function resolveDatabasePath(
  options: ResolveDatabasePathOptions = {},
): string {
  const env = options.env ?? process.env;

  if ('DATABASE_PATH' in env && env['DATABASE_PATH'] !== undefined) {
    return resolveDatabasePathFromEnv(env);
  }

  const envFile = resolve(options.envFilePath ?? '.env');
  if (existsSync(envFile)) {
    const parsed = parseDotenv(readFileSync(envFile, 'utf8'));
    if ('DATABASE_PATH' in parsed) {
      return resolveDatabasePathFromEnv(parsed);
    }
  }

  return DEFAULT_CONFIG_VALUES.DATABASE_PATH;
}
