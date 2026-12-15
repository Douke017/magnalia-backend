import type { SqlConnection } from './sql-connection.js';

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
 * Select a current term or clear the selection in one transaction.
 */
export async function setCurrentTerm(
  db: SqlConnection,
  period: string | null,
): Promise<CurrentTermResult> {
  return db.transaction(async () => {
    if (period === null) {
      await db.prepare('UPDATE semestre SET vigente = FALSE WHERE vigente = TRUE').run();
      return { vigente: null };
    }

    const trimmed = period.trim();
    const target = await db
      .prepare<[string], { id: string; periodo: string }>('SELECT id, periodo FROM semestre WHERE periodo = ? LIMIT 1')
      .get(trimmed);

    if (!target) {
      throw new TermNotFoundCliError(trimmed);
    }

    await db.prepare('UPDATE semestre SET vigente = FALSE WHERE vigente = TRUE').run();
    await db.prepare('UPDATE semestre SET vigente = TRUE WHERE id = ?').run(target.id);
    return { vigente: target };
  });
}
