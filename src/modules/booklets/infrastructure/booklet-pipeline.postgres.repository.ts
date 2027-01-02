import {
  type PageTranscription,
  type ScoredComparisonResult,
} from '../../verification-harness/application/ports/verification.port.js';
import { requireProcessingTerm } from '../../../database/processing-term.js';
import { Inject, Injectable } from '@nestjs/common';
import { DatabaseService } from '../../../database/database.service.js';
import type { SqlConnection } from '../../../database/sql-connection.js';
import { ArtifactCache } from '../../../storage/artifact-cache.js';
import { ObjectNotFoundError } from '../../../storage/object-storage.port.js';
import { parseSubjectRubricYaml } from '../../../storage/yaml-document.js';
import type { ReferenceEntry } from '../../exams/application/types/exams.types.js';
import {
  UNCERTAIN_READING_MESSAGE,
  uncertainReadingIssue,
} from '../../verification-harness/application/pipeline-validation.js';
import type {
  BookletPipelineRepository,
  PageTranscriptionArtifactReservation,
  SelectiveRevalidationTarget,
} from '../application/ports/booklet-pipeline.port.js';
import type { ClaimedBookletJob } from '../application/ports/booklets-repository.port.js';
import {
  PROCESS_BOOKLET_JOB_TYPE,
  type TranscribedStep,
} from '../application/types/booklets.types.js';
import {
  applySelectiveExerciseRevalidation,
  reviewScore,
  loadBookletAssessment,
  loadBookletStepsAndObservations,
  loadExamReferenceEntries,
  replaceBookletDevelopmentSteps,
  replaceBookletExerciseAssessments,
} from './booklet-records.helpers.js';

export const CONFIRM_BOOKLET_REPORT_OBJECT = Symbol(
  'CONFIRM_BOOKLET_REPORT_OBJECT',
);

export type ConfirmBookletReportObject = (
  db: SqlConnection,
  input: { bookletId: string; objectId: string; nowIso: string },
) => Promise<boolean>;

const activeLease = `
  id = @jobId AND referencia_entidad_id = @bookletId AND tipo = @tipo
  AND estado = 'PROCESANDO' AND lease_token = @leaseToken
  AND lease_expira_en > @nowIso AND etapa_cuadernillo = @stage
`;

function leaseParameters(lease: ClaimedBookletJob, nowIso: string) {
  return {
    jobId: lease.jobId,
    bookletId: lease.bookletId,
    tipo: PROCESS_BOOKLET_JOB_TYPE,
    leaseToken: lease.leaseToken,
    stage: lease.stage,
    nowIso,
  };
}

interface InputRow {
  docente_materia_id: string;
  rubrica_id: string | null;
  rubrica_clave: string | null;
  rubrica_sha256: string | null;
  examen_id: string;
  version: number;
  referencia_id: string;
  referencia_version_comparada: string | null;
  materia_codigo: string;
  materia_nombre: string;
  semestre_periodo: string;
  designacion: string;
  titulo: string;
  puntaje_total: number | null;
  estudiante: string;
  correo: string;
  puntaje_propuesto: number | null;
  puntaje_confirmado: number | null;
  hojas_completas: boolean;
}

@Injectable()
export class BookletPipelinePostgresRepository implements BookletPipelineRepository {
  private readonly preparedInputs = new WeakMap<
    ClaimedBookletJob,
    {
      readonly transcription: readonly TranscribedStep[];
      readonly referenceEntries: readonly ReferenceEntry[];
      readonly examMaximum: number | null;
      readonly selectiveTarget?: SelectiveRevalidationTarget;
    }
  >();

  constructor(
    private readonly database: DatabaseService,
    private readonly artifactCache: ArtifactCache,
    @Inject(CONFIRM_BOOKLET_REPORT_OBJECT)
    private readonly confirmObject: ConfirmBookletReportObject | null,
  ) {}

  async pendingPages(bookletId: string): Promise<number[]> {
    return (
      await this.database.sql
        .prepare<[string], { numero: number }>(
          `SELECT numero
           FROM cuadernillo_pagina
           WHERE cuadernillo_id = ? AND transcripcion_objeto_id IS NULL
           ORDER BY numero ASC`,
        )
        .all(bookletId)
    ).map((row) => row.numero);
  }

  async reservePageTranscriptionObject(
    reservation: PageTranscriptionArtifactReservation,
  ): Promise<void> {
    await this.database.sql
      .prepare(
        `INSERT INTO objeto_privado (
           id,
           proposito,
           clave_almacenamiento,
           mime_type,
           tamano_bytes,
           sha256,
           estado,
           creado_en,
           reserva_expira_en
         ) VALUES (
           @objectId,
           'TRANSCRIPCION_PAGINA',
           @storageKey,
           'application/yaml',
           @sizeBytes,
           @sha256,
           'PENDIENTE',
           @nowIso,
           @expiresAtIso
         )`,
      )
      .run(reservation);
  }

  async saveCheckpoint(
    lease: ClaimedBookletJob,
    page: number,
    result: PageTranscription,
    nowIso: string,
    objectId?: string,
  ): Promise<boolean> {
    if (!objectId) {
      return false;
    }
    const db = this.database.sql;
    return await db.transaction(async () => {
      const leaseOk = await db
        .prepare(`SELECT 1 FROM trabajo_cola WHERE ${activeLease}`)
        .get(leaseParameters(lease, nowIso));
      if (!leaseOk) {
        await db
          .prepare(
            `UPDATE objeto_privado
             SET reconciliacion_en = ?
             WHERE id = ? AND estado = 'PENDIENTE'`,
          )
          .run(nowIso, objectId);
        return false;
      }

      const confirmed = await db
        .prepare(
          `UPDATE objeto_privado
           SET estado = 'CONFIRMADO',
               confirmado_en = ?,
               reserva_expira_en = NULL
           WHERE id = ?
             AND proposito = 'TRANSCRIPCION_PAGINA'
             AND estado = 'PENDIENTE'
             AND reconciliacion_en IS NULL`,
        )
        .run(nowIso, objectId);
      if (confirmed.changes !== 1) {
        return false;
      }

      const updatedPage = await db
        .prepare(
          `UPDATE cuadernillo_pagina
           SET transcripcion_modelo = ?,
               transcripcion_objeto_id = ?,
               transcrita_en = ?
           WHERE cuadernillo_id = ?
             AND numero = ?
             AND transcripcion_objeto_id IS NULL`,
        )
        .run(result.model, objectId, nowIso, lease.bookletId, page);
      if (updatedPage.changes !== 1) {
        return false;
      }

      return true;
    });
  }

  async getInput(bookletId: string, lease?: ClaimedBookletJob) {
    const db = this.database.sql;
    const row = await db
      .prepare<[string], InputRow>(
        `SELECT
           c.examen_id,
           dm.id AS docente_materia_id,
           COALESCE(e.rubrica_objeto_id, CASE WHEN dm.rubrica_confirmada_en IS NOT NULL THEN dm.rubrica_objeto_id END) AS rubrica_id,
           op_rub.clave_almacenamiento AS rubrica_clave,
           op_rub.sha256 AS rubrica_sha256,
           c.version,
           e.referencia_version AS referencia_id,
           c.referencia_version_comparada,
           c.hojas_completas,
           m.codigo AS materia_codigo,
           m.nombre AS materia_nombre,
           s.periodo AS semestre_periodo,
           p.designacion,
           e.titulo,
           e.puntaje_total,
           per.nombre_completo AS estudiante,
           per.correo_universitario AS correo,
           c.puntaje_propuesto,
           c.puntaje_confirmado
         FROM cuadernillo c
         JOIN examen e ON e.id = c.examen_id
         JOIN paralelo p ON p.id = e.paralelo_id
         JOIN docente_materia dm ON dm.id = p.docente_materia_id
         JOIN materia m ON m.id = dm.materia_id
         JOIN semestre s ON s.id = p.semestre_id
         JOIN inscripcion i ON i.id = c.inscripcion_id AND i.paralelo_id = p.id
         JOIN persona per ON per.id = i.persona_id
         LEFT JOIN objeto_privado op_rub
           ON op_rub.id = COALESCE(e.rubrica_objeto_id, CASE WHEN dm.rubrica_confirmada_en IS NOT NULL THEN dm.rubrica_objeto_id END)
          AND op_rub.estado = 'CONFIRMADO'
         WHERE c.id = ?
           AND e.estado_referencia='CONFIRMADA' AND e.referencia_version IS NOT NULL
           AND (c.referencia_version_comparada IS NULL OR c.referencia_version_comparada=e.referencia_version)`,
      )
      .get(bookletId);
    if (!row || !row.referencia_id) {
      throw new Error(
        'Faltan los datos de la resolución o su referencia vigente.',
      );
    }

    const loadConfirmedRubric = async () => {
      if (!row.rubrica_id) {
        return [];
      }
      const groupRows = await db
        .prepare<
          [string],
          { grupo_rubrica_codigo: string; etiqueta_ejercicio: string }
        >(
          `SELECT grupo_rubrica_codigo, etiqueta_ejercicio
           FROM ejercicio
           WHERE examen_id = ?
           ORDER BY orden ASC`,
        )
        .all(row.examen_id);
      const exercisesByGroup = new Map<string, string[]>();
      for (const item of groupRows) {
        if (item.grupo_rubrica_codigo === 'GENERAL') {
          continue;
        }
        const list = exercisesByGroup.get(item.grupo_rubrica_codigo) ?? [];
        list.push(item.etiqueta_ejercicio);
        exercisesByGroup.set(item.grupo_rubrica_codigo, list);
      }

      if (row.rubrica_clave && row.rubrica_sha256) {
        try {
          const yamlText = await this.artifactCache.getTextBySha256(
            row.rubrica_clave,
            row.rubrica_sha256,
          );
          const parsedRubric = parseSubjectRubricYaml(yamlText);
          return [...parsedRubric.criteria]
            .filter((criterion) => criterion.active)
            .sort((left, right) => {
              if (
                (left.groupCode === 'GENERAL') !==
                (right.groupCode === 'GENERAL')
              ) {
                return left.groupCode === 'GENERAL' ? -1 : 1;
              }
              return (
                left.groupCode.localeCompare(right.groupCode) ||
                left.order - right.order
              );
            })
            .map((criterion) => ({
              nombre: criterion.name,
              descripcion: criterion.description,
              ejercicios:
                criterion.groupCode === 'GENERAL'
                  ? null
                  : (exercisesByGroup.get(criterion.groupCode) ?? []),
            }));
        } catch (error) {
          if (!(error instanceof ObjectNotFoundError)) {
            throw error;
          }
        }
      }

      return db
        .prepare<
          [string, string],
          {
            grupo_codigo: string;
            nombre: string;
            descripcion: string;
          }
        >(
          `SELECT cr.grupo_codigo, cr.nombre, cr.descripcion
           FROM criterio_rubrica cr
           WHERE cr.docente_materia_id = ? AND cr.rubrica_objeto_id = ? AND cr.activo
           ORDER BY (cr.grupo_codigo = 'GENERAL') DESC, cr.grupo_codigo, cr.orden`,
        )
        .all(row.docente_materia_id, row.rubrica_id)
        .then((criteriaRows) =>
          criteriaRows.map((criterion) => ({
            nombre: criterion.nombre,
            descripcion: criterion.descripcion,
            ejercicios:
              criterion.grupo_codigo === 'GENERAL'
                ? null
                : (exercisesByGroup.get(criterion.grupo_codigo) ?? []),
          })),
        );
    };

    const [
      rubric,
      { transcription, observations },
      { entries, exercises },
      assessment,
      pendingSelectiveRow,
    ] = await Promise.all([
      loadConfirmedRubric(),
      loadBookletStepsAndObservations(db, this.artifactCache, bookletId),
      loadExamReferenceEntries(db, this.artifactCache, row.examen_id, row.referencia_id),
      loadBookletAssessment(db, {
        bookletId,
        referenceVersionId: row.referencia_id,
        bookletVersion: row.version,
        examMaximum: row.puntaje_total,
      }),
      db
        .prepare<
          [string],
          {
            id: string;
            ejercicio_id: string;
            pagina_numero: number;
            orden: number;
          }
        >(
          `SELECT id, ejercicio_id, pagina_numero, orden
           FROM paso_desarrollo
           WHERE cuadernillo_id = ?
             AND tipo_error_codigo = 'REVALIDACION_PENDIENTE'
             AND ejercicio_id IS NOT NULL
           ORDER BY pagina_numero ASC, orden ASC
           LIMIT 1`,
        )
        .get(bookletId),
    ]);

    const selectiveTarget: SelectiveRevalidationTarget | undefined =
      pendingSelectiveRow &&
      row.referencia_version_comparada !== null &&
      row.referencia_version_comparada === row.referencia_id &&
      assessment !== null &&
      assessment.items.some(
        (item) => item.ejercicioId === pendingSelectiveRow.ejercicio_id,
      )
        ? {
            stepId: pendingSelectiveRow.id,
            exerciseId: pendingSelectiveRow.ejercicio_id,
            pageNumber: pendingSelectiveRow.pagina_numero,
            pageOrder: pendingSelectiveRow.orden,
          }
        : undefined;

    if (!entries.length) throw new Error('La referencia cambió durante la lectura.');
    if (lease?.stage === 'COMPARANDO') {
      // A superseded worker can finish after the new one starts on the same
      // booklet. Keep each prepared reading tied to its own claim.
      this.preparedInputs.set(lease, {
        transcription,
        referenceEntries: entries,
        examMaximum: row.puntaje_total,
        ...(selectiveTarget ? { selectiveTarget } : {}),
      });
    }

    return {
      rubric: !row.rubrica_id ? undefined : rubric
        .filter(rule => rule.ejercicios === null || rule.ejercicios.length > 0)
        .map(({nombre, descripcion, ejercicios}) =>
          ejercicios ? {nombre, descripcion, ejercicios} : {nombre, descripcion}),
      referenceId: row.referencia_id,
      completePages: row.hojas_completas,
      referenceEntries: entries,
      ...(selectiveTarget ? { selectiveTarget } : {}),
      report: {
        bookletId,
        version: row.version,
        section: {
          subjectCode: row.materia_codigo,
          subjectName: row.materia_nombre,
          termPeriod: row.semestre_periodo,
          designation: row.designacion,
        },
        exam: {
          title: row.titulo,
          maximumScore: assessment
            ? assessment.puntajeMaximo
            : row.puntaje_total,
        },
        student: { name: row.estudiante, email: row.correo },
        reference: exercises,
        referenceVersion: row.referencia_id,
        transcription,
        observations,
        estimatedScore: row.puntaje_confirmado ?? reviewScore(assessment, row.puntaje_propuesto),
        assessment,
        issues: uncertainReadingIssue(transcription, observations),
      },
    };
  }

  async finalizeComparison(
    lease: ClaimedBookletJob,
    referenceId: string,
    result: ScoredComparisonResult,
    uncertainReading: boolean,
    nowIso: string,
  ): Promise<boolean> {
    const prepared = this.preparedInputs.get(lease);
    this.preparedInputs.delete(lease);
    if (!prepared) return false;
    const {
      transcription,
      referenceEntries,
      examMaximum,
      selectiveTarget,
    } = prepared;
    const db = this.database.sql;
    return await db.transaction(async () => {
      // Serialize publication with the version swap, after the model returns.
      const matchingVersion = selectiveTarget
        ? await db
            .prepare(
              `SELECT 1
               FROM examen e
               JOIN cuadernillo c ON c.examen_id = e.id
               WHERE e.id = ?
                 AND c.id = ?
                 AND e.referencia_version = ?
                 AND c.referencia_version_comparada = ?
               FOR SHARE OF e`,
            )
            .get(lease.examId, lease.bookletId, referenceId, referenceId)
        : await db
            .prepare(
              'SELECT 1 FROM examen WHERE id=? AND referencia_version=? FOR SHARE',
            )
            .get(lease.examId, referenceId);
      if (!matchingVersion) return false;
      await requireProcessingTerm(db, { examId: lease.examId }, true);
      const job = await db
        .prepare(
          `UPDATE trabajo_cola
           SET estado = 'EN_COLA',
               etapa_cuadernillo = 'GENERANDO_PDF',
               intentos = 0,
               lease_token = NULL,
               lease_expira_en = NULL,
               ultimo_error_codigo = NULL,
               disponible_en = @nowIso,
               actualizado_en = @nowIso
           WHERE ${activeLease}`,
        )
        .run(leaseParameters(lease, nowIso));
      if (job.changes !== 1) return false;

      if (selectiveTarget) {
        const selectiveOutcome = await applySelectiveExerciseRevalidation(db, {
          bookletId: lease.bookletId,
          examMaximum,
          target: selectiveTarget,
          transcription,
          referenceExercises: referenceEntries,
          result,
        });
        await db
          .prepare(
            `UPDATE cuadernillo
             SET estado_proceso = 'POR_CONFIRMAR',
                 estado_informe = 'PENDIENTE',
                 referencia_version_comparada = ?,
                 modelo_comparacion = COALESCE(?, modelo_comparacion),
                 puntaje_propuesto = ?,
                 incidencia_codigo = ?,
                 incidencia_mensaje = ?,
                 incidencia_reintentable = FALSE,
                 actualizado_en = ?
             WHERE id = ?`,
          )
          .run(
            referenceId,
            result.model,
            selectiveOutcome.proposedScore,
            selectiveOutcome.uncertainReading ? 'LECTURA_DUDOSA' : null,
            selectiveOutcome.uncertainReading ? UNCERTAIN_READING_MESSAGE : null,
            nowIso,
            lease.bookletId,
          );
        return true;
      }

      await db
        .prepare(
          `UPDATE cuadernillo
           SET estado_proceso = 'POR_CONFIRMAR',
               estado_informe = 'PENDIENTE',
               referencia_version_comparada = ?,
               modelo_comparacion = ?,
               puntaje_propuesto = ?,
               incidencia_codigo = ?,
               incidencia_mensaje = ?,
               incidencia_reintentable = FALSE,
               actualizado_en = ?
           WHERE id = ?`,
        )
        .run(
          referenceId,
          result.model,
          result.estimatedScore,
          uncertainReading ? 'LECTURA_DUDOSA' : null,
          uncertainReading ? UNCERTAIN_READING_MESSAGE : null,
          nowIso,
          lease.bookletId,
        );

      await replaceBookletDevelopmentSteps(
        db,
        lease.bookletId,
        transcription,
        result.observations,
        referenceEntries,
      );
      await replaceBookletExerciseAssessments(
        db,
        lease.bookletId,
        result.assessment,
      );
      return true;
    });
  }

  async finalizeReport(
    lease: ClaimedBookletJob,
    objectId: string,
    uncertainReading: boolean,
    nowIso: string,
  ): Promise<boolean> {
    const db = this.database.sql;
    return await db.transaction(async () => {
      const currentVersion = await db.prepare(
        `SELECT 1 FROM examen e JOIN cuadernillo c ON c.examen_id=e.id
         WHERE c.id=? AND e.referencia_version=c.referencia_version_comparada FOR SHARE OF e`,
      ).get(lease.bookletId);
      if (!currentVersion) return false;
      const parameters = leaseParameters(lease, nowIso);
      const current = await db
        .prepare(`SELECT 1 FROM trabajo_cola WHERE ${activeLease} FOR UPDATE`)
        .get(parameters);
      if (
        !current ||
        !(await this.confirmObject?.(db, {
          bookletId: lease.bookletId,
          objectId,
          nowIso,
        }))
      ) {
        return false;
      }

      await db
        .prepare(
          `UPDATE trabajo_cola
           SET estado = 'COMPLETADO',
               lease_token = NULL,
               lease_expira_en = NULL,
               ultimo_error_codigo = NULL,
               actualizado_en = @nowIso
           WHERE ${activeLease}`,
        )
        .run(parameters);

      await db
        .prepare(
          `UPDATE cuadernillo
           SET estado_informe = 'LISTO',
               informe_objeto_id = ?,
               incidencia_reintentable = FALSE,
               incidencia_codigo = ?,
               incidencia_mensaje = ?,
               actualizado_en = ?
           WHERE id = ?`,
        )
        .run(
          objectId,
          uncertainReading ? 'LECTURA_DUDOSA' : null,
          uncertainReading ? UNCERTAIN_READING_MESSAGE : null,
          nowIso,
          lease.bookletId,
        );
      return true;
    });
  }
}
