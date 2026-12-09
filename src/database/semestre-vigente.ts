import type Database from 'better-sqlite3';
import { runImmediateTransaction } from './database.service.js';

export class SemestreNoEncontradoCliError extends Error {
  constructor(readonly periodo: string) {
    super(`No existe un semestre registrado con el periodo "${periodo}".`);
    this.name = 'SemestreNoEncontradoCliError';
  }
}

export interface SemestreVigenteResultado {
  readonly vigente: { readonly id: string; readonly periodo: string } | null;
}

/**
 * Designa de forma explicita el semestre vigente (o desactiva todos cuando
 * `periodo === null`) dentro de una unica transaccion BEGIN IMMEDIATE.
 */
export function setSemestreVigente(
  db: Database.Database,
  periodo: string | null,
): SemestreVigenteResultado {
  return runImmediateTransaction(db, (): SemestreVigenteResultado => {
    if (periodo === null) {
      db.prepare('UPDATE semestre SET vigente = 0 WHERE vigente = 1').run();
      return { vigente: null };
    }

    const trimmed = periodo.trim();
    const target = db
      .prepare('SELECT id, periodo FROM semestre WHERE periodo = ? LIMIT 1')
      .get(trimmed) as { id: string; periodo: string } | undefined;

    if (!target) {
      throw new SemestreNoEncontradoCliError(trimmed);
    }

    db.prepare('UPDATE semestre SET vigente = 0 WHERE vigente = 1').run();
    db.prepare('UPDATE semestre SET vigente = 1 WHERE id = ?').run(target.id);
    return { vigente: target };
  });
}
