import { InactiveTermError } from '../common/processing-failure.js';
import type { SqlConnection } from './sql-connection.js';

// Only call after ownership checks or with a job claimed by the worker.
// Lock the term during a final database write, never during a remote call.
export async function requireProcessingTerm(
  db: SqlConnection,
  scope: { sectionId: string } | { examId: string },
  lock = false,
): Promise<void> {
  const bySection = 'sectionId' in scope;
  const row = await db
    .prepare<[string], { vigente: boolean }>(
      `SELECT s.vigente FROM paralelo p
     JOIN semestre s ON s.id = p.semestre_id
     ${bySection ? '' : 'JOIN examen e ON e.paralelo_id = p.id'}
     WHERE ${bySection ? 'p.id' : 'e.id'} = ?
     ${lock ? 'FOR SHARE OF s' : ''}`,
    )
    .get(bySection ? scope.sectionId : scope.examId);
  if (!row?.vigente) throw new InactiveTermError();
}
