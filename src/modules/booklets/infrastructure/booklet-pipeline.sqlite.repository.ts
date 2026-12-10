import { Inject, Injectable } from '@nestjs/common';
import type Database from 'better-sqlite3';
import {
  DatabaseService,
  runImmediateTransaction,
} from '../../../database/database.service.js';
import type { ReferenceExercise } from '../../exams/application/types/exams.types.js';
import { exerciseKey } from '../application/arithmetic-comparator.js';
import type {
  BookletPipelineRepository,
  PageStep,
  ComparisonResult,
  PageTranscription,
} from '../application/ports/booklet-pipeline.port.js';
import type { ClaimedBookletJob } from '../application/ports/booklets-repository.port.js';
import {
  PROCESS_BOOKLET_JOB_TYPE,
  type Phase1Observation,
  type TranscribedStep,
} from '../application/types/booklets.types.js';
import {
  uncertainReadingIssue,
  UNCERTAIN_READING_MESSAGE,
} from '../application/pipeline-validation.js';

export const CONFIRM_BOOKLET_REPORT_OBJECT = Symbol(
  'CONFIRM_BOOKLET_REPORT_OBJECT',
);

export type ConfirmBookletReportObject = (
  db: Database.Database,
  input: { bookletId: string; objectId: string; nowIso: string },
) => boolean;

const activeLease = `
  id = @jobId AND recurso_id = @bookletId AND tipo = @tipo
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
  transcripcion_json: string;
  observaciones_json: string;
  puntaje_estimado: number | null;
}

@Injectable()
export class BookletPipelineSqliteRepository implements BookletPipelineRepository {
  constructor(
    private readonly database: DatabaseService,
    @Inject(CONFIRM_BOOKLET_REPORT_OBJECT)
    private readonly confirmObject: ConfirmBookletReportObject | null,
  ) {}

  pendingPages(bookletId: string): number[] {
    return this.database
      .getConnection()
      .prepare<[string], { numero: number }>(
        `
      SELECT cp.numero FROM cuadernillo_pagina cp
      LEFT JOIN cuadernillo_transcripcion_pagina tp
        ON tp.cuadernillo_id = cp.cuadernillo_id AND tp.numero = cp.numero
      WHERE cp.cuadernillo_id = ? AND tp.numero IS NULL ORDER BY cp.numero
    `,
      )
      .all(bookletId)
      .map((row) => row.numero);
  }

  saveCheckpoint(
    lease: ClaimedBookletJob,
    page: number,
    result: PageTranscription,
    nowIso: string,
  ): boolean {
    return (
      this.database
        .getConnection()
        .prepare(
          `
      INSERT INTO cuadernillo_transcripcion_pagina (cuadernillo_id, numero, modelo, pasos_json, creado_en)
      SELECT @bookletId, @pagina, @modelo, @pasos, @nowIso FROM trabajo_cola
      WHERE ${activeLease}
      ON CONFLICT (cuadernillo_id, numero) DO NOTHING
    `,
        )
        .run({
          ...leaseParameters(lease, nowIso),
          pagina: page,
          modelo: result.model,
          pasos: JSON.stringify(result.steps),
        }).changes === 1
    );
  }

  getTranscription(bookletId: string): TranscribedStep[] {
    const pages = this.database
      .getConnection()
      .prepare<[string], { numero: number; pasos_json: string }>(
        `
      SELECT numero, pasos_json FROM cuadernillo_transcripcion_pagina WHERE cuadernillo_id = ? ORDER BY numero
    `,
      )
      .all(bookletId);
    const lastByExercise = new Map<string, number>();
    return pages.flatMap(({ numero: number, pasos_json }) =>
      (JSON.parse(pasos_json) as PageStep[]).map((input) => {
        const key = exerciseKey(input.ejercicio);
        const step = (lastByExercise.get(key) ?? 0) + 1;
        lastByExercise.set(key, step);
        return { ...input, pagina: number, paso: step };
      }),
    );
  }

  getInput(bookletId: string) {
    const row = this.database
      .getConnection()
      .prepare<[string], InputRow>(
        `
      SELECT c.version, r.id AS referencia_id, r.ejercicios_json,
        m.codigo AS materia_codigo, m.nombre AS materia_nombre, s.periodo AS semestre_periodo,
        p.designacion, e.titulo, e.puntaje_maximo, per.nombre_completo AS estudiante,
        per.correo_universitario AS correo, c.transcripcion_json, c.observaciones_json, c.puntaje_estimado
      FROM cuadernillo c
      JOIN examen e ON e.id = c.examen_id
      JOIN referencia_examen r ON r.examen_id = e.id
      JOIN paralelo p ON p.id = e.paralelo_id
      JOIN materia m ON m.id = p.materia_id
      JOIN semestre s ON s.id = p.semestre_id
      JOIN inscripcion i ON i.id = c.inscripcion_id AND i.paralelo_id = p.id
      JOIN persona per ON per.id = i.persona_id
      WHERE c.id = ? AND e.estado_referencia = 'LISTA'
        AND (c.referencia_comparada_id IS NULL OR c.referencia_comparada_id = r.id)
    `,
      )
      .get(bookletId);
    if (!row)
      throw new Error(
        'Faltan los datos del cuadernillo o su referencia vigente.',
      );
    const transcription = JSON.parse(
      row.transcripcion_json,
    ) as TranscribedStep[];
    const observations = JSON.parse(
      row.observaciones_json,
    ) as Phase1Observation[];
    return {
      referenceId: row.referencia_id,
      report: {
        bookletId,
        version: row.version,
        section: {
          subjectCode: row.materia_codigo,
          subjectName: row.materia_nombre,
          termPeriod: row.semestre_periodo,
          designation: row.designacion,
        },
        exam: { title: row.titulo, maximumScore: row.puntaje_maximo },
        student: { name: row.estudiante, email: row.correo },
        reference: JSON.parse(row.ejercicios_json) as ReferenceExercise[],
        transcription,
        observations,
        estimatedScore: row.puntaje_estimado,
        issues: uncertainReadingIssue(transcription, observations),
      },
    };
  }

  finalizeComparison(
    lease: ClaimedBookletJob,
    referenceId: string,
    result: ComparisonResult,
    uncertainReading: boolean,
    nowIso: string,
  ): boolean {
    const db = this.database.getConnection();
    return runImmediateTransaction(db, () => {
      const job = db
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

      db.prepare(
        `
        UPDATE cuadernillo SET estado = 'GENERANDO_PDF', referencia_comparada_id = ?,
          modelo_comparacion = ?, observaciones_json = ?, puntaje_estimado = ?,
          incidencia_codigo = ?, incidencia_mensaje = ?, incidencia_reintentable = 0, actualizado_en = ?
        WHERE id = ?
      `,
      ).run(
        referenceId,
        result.model,
        JSON.stringify(result.observations),
        result.estimatedScore,
        uncertainReading ? 'LECTURA_DUDOSA' : null,
        uncertainReading ? UNCERTAIN_READING_MESSAGE : null,
        nowIso,
        lease.bookletId,
      );
      return true;
    });
  }

  finalizeReport(
    lease: ClaimedBookletJob,
    objectId: string,
    uncertainReading: boolean,
    nowIso: string,
  ): boolean {
    const db = this.database.getConnection();
    return runImmediateTransaction(db, () => {
      const parameters = leaseParameters(lease, nowIso);
      const current = db
        .prepare(`SELECT 1 FROM trabajo_cola WHERE ${activeLease}`)
        .get(parameters);
      if (
        !current ||
        !this.confirmObject?.(db, {
          bookletId: lease.bookletId,
          objectId,
          nowIso,
        })
      )
        return false;

      db.prepare(
        `
        UPDATE trabajo_cola SET estado = 'COMPLETADO', lease_token = NULL, lease_expira_en = NULL,
          ultimo_error_codigo = NULL, actualizado_en = @nowIso WHERE ${activeLease}
      `,
      ).run(parameters);
      db.prepare(
        `
        UPDATE cuadernillo SET estado = 'LISTO', informe_disponible = 1, incidencia_reintentable = 0,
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
