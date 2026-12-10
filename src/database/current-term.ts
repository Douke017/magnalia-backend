import type Database from 'better-sqlite3';
import { runImmediateTransaction } from './database.service.js';

export class TermNotFoundCliError extends Error {
  constructor(readonly periodo: string) {
    super(`No existe un semestre registrado con el periodo "${periodo}".`);
    this.name = 'TermNotFoundCliError';
  }
}

export interface CurrentTermResult {
  readonly vigente: { readonly id: string; readonly periodo: string } | null;
}

/**
 * Select a current term or clear the selection in one immediate transaction.
 */
export function setCurrentTerm(
  db: Database.Database,
  period: string | null,
): CurrentTermResult {
  return runImmediateTransaction(db, (): CurrentTermResult => {
    if (period === null) {
      db.prepare('UPDATE semestre SET vigente = 0 WHERE vigente = 1').run();
      return { vigente: null };
    }

    const trimmed = period.trim();
    const target = db
      .prepare('SELECT id, periodo FROM semestre WHERE periodo = ? LIMIT 1')
      .get(trimmed) as { id: string; periodo: string } | undefined;

    if (!target) {
      throw new TermNotFoundCliError(trimmed);
    }

    db.prepare('UPDATE semestre SET vigente = 0 WHERE vigente = 1').run();
    db.prepare('UPDATE semestre SET vigente = 1 WHERE id = ?').run(target.id);
    return { vigente: target };
  });
}
