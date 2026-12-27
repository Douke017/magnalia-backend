import { createHash } from 'node:crypto';
import type { RubricImpactPreviewView } from './types/subject-rubric.types.js';

// Bind confirmation to the semester and the exams shown in the preview.
export function rubricImpactHash(view: RubricImpactPreviewView): string {
  const exams = [...view.afectados, ...view.excluidosCerrados]
    .sort((a, b) => a.examenId.localeCompare(b.examenId))
    .map((e) => [e.examenId, e.paraleloId, e.estadoCiclo, e.puntajeTotal]);
  return createHash('sha256')
    .update(JSON.stringify([view.docenteMateriaId, view.semestreVigente?.id, exams]))
    .digest('hex');
}
