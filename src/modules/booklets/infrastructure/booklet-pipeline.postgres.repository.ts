import { Inject, Injectable } from '@nestjs/common';
import type { SqlConnection } from '../../../database/sql-connection.js';
import { DatabaseService } from '../../../database/database.service.js';
import { readReferenceEntries } from '../../exams/application/reference-identity.js';
import type { ReferenceExercise } from '../../exams/application/types/exams.types.js';
import type {
  BookletPipelineRepository,
  ScoredComparisonResult,
  PageTranscription,
} from '../application/ports/booklet-pipeline.port.js';
import type { ClaimedBookletJob } from '../application/ports/booklets-repository.port.js';
import {
  PROCESS_BOOKLET_JOB_TYPE,
  type TranscribedStep,
} from '../application/types/booklets.types.js';
import {
  uncertainReadingIssue,
  UNCERTAIN_READING_MESSAGE,
} from '../application/pipeline-validation.js';
import {
  loadBookletAssessment,
  loadBookletObservations,
  loadBookletTranscription,
  replaceBookletAssessmentItems,
  replaceBookletObservations,
} from './booklet-records.helpers.js';

export const CONFIRM_BOOKLET_REPORT_OBJECT = Symbol(
  'CONFIRM_BOOKLET_REPORT_OBJECT',
);

export type ConfirmBookletReportObject = (
  db: SqlConnection,
  input: { bookletId: string; objectId: string; nowIso: string },
) => Promise<boolean>;

const activeLease = `
  id = @jobId AND cuadernillo_id = @bookletId AND tipo = @tipo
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
  version: number;
  referencia_id: string;
  ejercicios_json: string;
  materia_codigo: string;
  materia_nombre: string;
  semestre_periodo: string;
  designacion: string;
  titulo: string;
  puntaje_maximo: number | null;
  estudiante: string;
  correo: string;
  puntaje_estimado: number | null;
  hojas_completas: boolean;
}

@Injectable()
export class BookletPipelinePostgresRepository implements BookletPipelineRepository {
  constructor(
    private readonly database: DatabaseService,
    @Inject(CONFIRM_BOOKLET_REPORT_OBJECT)
    private readonly confirmObject: ConfirmBookletReportObject | null,
  ) {}

  async pendingPages(bookletId: string): Promise<number[]> {
    return (await this.database.sql
      .prepare<[string], { numero: number }>(
        `
      SELECT cp.numero FROM cuadernillo_pagina cp
      LEFT JOIN cuadernillo_transcripcion_pagina tp
        ON tp.cuadernillo_id = cp.cuadernillo_id AND tp.numero = cp.numero
      WHERE cp.cuadernillo_id = ? AND tp.numero IS NULL ORDER BY cp.numero
    `,
      )
      .all(bookletId)).map((row) => row.numero);
  }

  async saveCheckpoint(
    lease: ClaimedBookletJob,
    page: number,
    result: PageTranscription,
    nowIso: string,
  ): Promise<boolean> {
    return (
      (await this.database.sql
        .prepare(
          `
      INSERT INTO cuadernillo_transcripcion_pagina (cuadernillo_id, numero, modelo, pasos_json, creado_en)
      SELECT @bookletId, @pagina, @modelo, @pasos::jsonb, @nowIso FROM trabajo_cola
      WHERE ${activeLease}
      ON CONFLICT (cuadernillo_id, numero) DO NOTHING
    `,
        )
        .run({
          ...leaseParameters(lease, nowIso),
          pagina: page,
          modelo: result.model,
          pasos: JSON.stringify(result.steps),
        })).changes === 1
    );
  }

  async getTranscription(bookletId: string): Promise<TranscribedStep[]> {
    return loadBookletTranscription(this.database.sql, bookletId);
  }

  async getInput(bookletId: string) {
    const db = this.database.sql;
    const row = await db
      .prepare<[string], InputRow>(
        `
      SELECT c.version, r.id AS referencia_id, r.ejercicios_json,
        c.hojas_completas,
        m.codigo AS materia_codigo, m.nombre AS materia_nombre, s.periodo AS semestre_periodo,
        p.designacion, e.titulo, e.puntaje_maximo, per.nombre_completo AS estudiante,
        per.correo_universitario AS correo, c.puntaje_estimado
      FROM cuadernillo c
      JOIN examen e ON e.id = c.examen_id
      JOIN referencia_examen r ON r.examen_id = e.id AND (
        r.id = c.referencia_comparada_id OR (c.referencia_comparada_id IS NULL AND r.vigente = TRUE))
      JOIN paralelo p ON p.id = e.paralelo_id
      JOIN materia m ON m.id = p.materia_id
      JOIN semestre s ON s.id = p.semestre_id
      JOIN inscripcion i ON i.id = c.inscripcion_id AND i.paralelo_id = p.id
      JOIN persona per ON per.id = i.persona_id
      WHERE c.id = ? AND (c.referencia_comparada_id IS NOT NULL OR e.estado_referencia = 'LISTA')
    `,
      )
      .get(bookletId);
    if (!row) {
      throw new Error(
        'Faltan los datos del cuadernillo o su referencia vigente.',
      );
    }

    const [transcription, observations, assessment] = await Promise.all([
      loadBookletTranscription(db, bookletId),
      loadBookletObservations(db, bookletId),
      loadBookletAssessment(db, {
        bookletId,
        referenceVersionId: row.referencia_id,
        bookletVersion: row.version,
        examMaximum: row.puntaje_maximo,
      }),
    ]);

    return {
      referenceId: row.referencia_id,
      completePages: row.hojas_completas,
      referenceEntries: readReferenceEntries(row.referencia_id, row.ejercicios_json),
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
          maximumScore: assessment ? assessment.puntajeMaximo : row.puntaje_maximo,
        },
        student: { name: row.estudiante, email: row.correo },
        reference: JSON.parse(row.ejercicios_json) as ReferenceExercise[],
        referenceVersion: row.referencia_id,
        transcription,
        observations,
        estimatedScore: row.puntaje_estimado,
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
    const db = this.database.sql;
    return await db.transaction(async () => {
      const job = await db
        .prepare(
          `
        UPDATE trabajo_cola SET estado = 'EN_COLA', etapa_cuadernillo = 'GENERANDO_PDF',
          intentos = 0, lease_token = NULL, lease_expira_en = NULL, ultimo_error_codigo = NULL,
          disponible_en = @nowIso, actualizado_en = @nowIso
        WHERE ${activeLease}
      `,
        )
        .run(leaseParameters(lease, nowIso));
      if (job.changes !== 1) return false;

      await db.prepare(
        `
        UPDATE cuadernillo SET estado = 'GENERANDO_PDF', referencia_comparada_id = ?,
          modelo_comparacion = ?, puntaje_estimado = ?,
          incidencia_codigo = ?, incidencia_mensaje = ?, incidencia_reintentable = FALSE, actualizado_en = ?
        WHERE id = ?
      `,
      ).run(
        referenceId,
        result.model,
        result.estimatedScore,
        uncertainReading ? 'LECTURA_DUDOSA' : null,
        uncertainReading ? UNCERTAIN_READING_MESSAGE : null,
        nowIso,
        lease.bookletId,
      );

      await replaceBookletObservations(db, lease.bookletId, result.observations);
      await replaceBookletAssessmentItems(db, lease.bookletId, result.assessment);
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
      const parameters = leaseParameters(lease, nowIso);
      const current = await db
        .prepare(`SELECT 1 FROM trabajo_cola WHERE ${activeLease}`)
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

      await db.prepare(
        `
        UPDATE trabajo_cola SET estado = 'COMPLETADO', lease_token = NULL, lease_expira_en = NULL,
          ultimo_error_codigo = NULL, actualizado_en = @nowIso WHERE ${activeLease}
      `,
      ).run(parameters);
      await db.prepare(
        `
        UPDATE cuadernillo SET estado = 'LISTO', informe_disponible = TRUE, incidencia_reintentable = FALSE,
          incidencia_codigo = ?, incidencia_mensaje = ?, actualizado_en = ? WHERE id = ?
      `,
      ).run(
        uncertainReading ? 'LECTURA_DUDOSA' : null,
        uncertainReading ? UNCERTAIN_READING_MESSAGE : null,
        nowIso,
        lease.bookletId,
      );
      return true;
    });
  }
}
