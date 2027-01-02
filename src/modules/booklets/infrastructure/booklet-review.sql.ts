// The worker leaves the comparison queued while the teacher confirms an applicable rubric.
// Use the same condition for list, detail, deduplicated requests and job claims.
export const rubricAvailable = `EXISTS (
  SELECT 1 FROM examen er
  JOIN paralelo pr ON pr.id=er.paralelo_id
  JOIN docente_materia dr ON dr.id=pr.docente_materia_id
  JOIN criterio_rubrica cr ON cr.docente_materia_id=dr.id AND cr.activo
    AND cr.rubrica_objeto_id=COALESCE(er.rubrica_objeto_id,
      CASE WHEN dr.rubrica_confirmada_en IS NOT NULL THEN dr.rubrica_objeto_id END)
    AND (
      cr.grupo_codigo='GENERAL'
      OR EXISTS (
        SELECT 1 FROM ejercicio ej
        WHERE ej.examen_id=er.id AND ej.grupo_rubrica_codigo=cr.grupo_codigo
      )
    )
  JOIN objeto_privado op ON op.id=cr.rubrica_objeto_id AND op.estado='CONFIRMADO'
  WHERE er.id=c.examen_id
)`;

// Shared by the detail projection and the locked correction transaction.
// The enclosing query uses c for the booklet, ex for its exam, p for its section.
export const editableBooklet = `(
  c.estado_proceso='POR_CONFIRMAR' AND c.estado_informe='LISTO'
  AND c.informe_objeto_id IS NOT NULL AND c.hojas_completas
  AND ex.estado_ciclo IN ('ABIERTO','REABIERTO')
  AND ex.referencia_version=c.referencia_version_comparada
  AND EXISTS(SELECT 1 FROM semestre WHERE id=p.semestre_id AND vigente)
  AND ${rubricAvailable}
)`;
