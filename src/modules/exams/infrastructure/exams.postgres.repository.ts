import { requireProcessingTerm } from '../../../database/processing-term.js';
import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import type {
  ProcessingIssueCode,
  ReferenceStatus,
} from '../../../common/constants/app.constants.js';
import type { StatementMimeType } from '../../../common/validation/file-magic.js';
import { resumeBookletsForReference } from '../../../database/booklet-reference-resume.js';
import {
  DatabaseService,
  isDatabaseTemporarilyUnavailable,
} from '../../../database/database.service.js';
import {
  EXAM_EVENTS_PG_CHANNEL,
  type SqlConnection,
} from '../../../database/sql-connection.js';
import type { ResultCriterion } from '../application/types/exams.types.js';
import {
  EXAM_IDEMPOTENCY_OPERATION,
  EXAM_REFERENCE_JOB_TYPE,
  ExamDependencyUnavailableError,
  type ExamCycleStatus,
  type ExamSummary,
  type ProcessingIssue,
  type StatementDownloadMetadata,
  type WeightImpactExamItem,
  type WeightImpactPreview,
} from '../application/types/exams.types.js';
import type {
  ClaimedReferenceJob,
  CommitConfirmReferenceResult,
  ConfirmExamWithJobInput,
  ConfirmExamWithJobResult,
  ExamEvent,
  ExamIdempotencyHit,
  ExamsRepositoryPort,
  PrepareConfirmReferenceResult,
  PreparedSolvedExerciseRecord,
  ReconcilablePendingObject,
  RegisterPendingObjectInput,
  RequestRetryResult,
  StoredExamDetailRecord,
  StoredExerciseSolutionRecord,
} from '../application/ports/exams-repository.port.js';
import {
  identifyReferenceExercise,
  parentExerciseKeys,
} from '../domain/reference-exercises.js';

type DbReferenceStatus =
  | 'EN_COLA'
  | 'PROCESANDO'
  | 'POR_CONFIRMAR'
  | 'CONFIRMADA'
  | 'FALLIDA';

interface ExamRow {
  id: string;
  elemento_id: string;
  titulo: string;
  puntaje_total: number | null;
  estado_referencia: DbReferenceStatus;
  estado_ciclo: ExamCycleStatus;
  incidencia_codigo: ProcessingIssueCode | null;
  incidencia_mensaje: string | null;
  incidencia_reintentable: boolean;
  actualizado_en: string;
}

interface ExamDetailHeaderRow extends ExamRow {
  referencia_version: string | null;
  trabajo_intentos: number | null;
  trabajo_max_intentos: number | null;
}

interface ExerciseJoinRow {
  id: string;
  orden: number;
  clave_ejercicio: string;
  etiqueta_ejercicio: string;
  enunciado_latex: string;
  grupo_rubrica_codigo: string;
  solucion_objeto_id: string | null;
  solucion_clave: string | null;
  solucion_sha256: string | null;
  resultado_esperado_latex: string | null;
  puntaje_maximo: number | null;
}

interface JobCandidateRow {
  id: string;
  referencia_entidad_id: string;
  estado: string;
  intentos: number;
  max_intentos: number;
}

function mapDbReferenceStatus(
  dbStatus: DbReferenceStatus,
  issueCode: ProcessingIssueCode | null,
): ReferenceStatus {
  if (dbStatus === 'CONFIRMADA') {
    return 'LISTA';
  }
  if (dbStatus === 'POR_CONFIRMAR') {
    return issueCode === 'REFERENCIA_INCOMPLETA'
      ? 'REQUIERE_REVISION'
      : 'LISTA';
  }
  return dbStatus;
}

function parseExamEventPayload(
  raw: string,
  expectedExamId: string,
): ExamEvent | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (typeof parsed !== 'object' || parsed === null) {
    return null;
  }
  const record = parsed as Record<string, unknown>;
  if (record['examenId'] !== expectedExamId) {
    return null;
  }
  if (
    record['tipo'] === 'referencia' &&
    (record['cambio'] === 'estado' || record['cambio'] === 'version')
  ) {
    return {
      tipo: 'referencia',
      examenId: expectedExamId,
      cambio: record['cambio'],
    };
  }
  if (
    record['tipo'] === 'cuadernillo' &&
    typeof record['cuadernilloId'] === 'string' &&
    record['cuadernilloId'].length > 0 &&
    (record['cambio'] === 'recepcion' ||
      record['cambio'] === 'avance' ||
      record['cambio'] === 'estado' ||
      record['cambio'] === 'informe')
  ) {
    return {
      tipo: 'cuadernillo',
      examenId: expectedExamId,
      cuadernilloId: record['cuadernilloId'],
      cambio: record['cambio'],
    };
  }
  return null;
}

function buildReferenceConfirmOperation(examId: string): string {
  return `CONFIRMAR_REFERENCIA:${examId}`;
}

function addSecondsIso(baseIso: string, seconds: number): string {
  return new Date(Date.parse(baseIso) + seconds * 1000).toISOString();
}

async function scheduleUnconfirmedObjectCleanupTx(
  db: SqlConnection,
  objectId: string,
  nowIso: string,
): Promise<void> {
  await db
    .prepare(
      `UPDATE objeto_privado
       SET estado = 'PENDIENTE',
           reconciliacion_en = ?
       WHERE id = ? AND estado != 'CONFIRMADO'`,
    )
    .run(nowIso, objectId);
}

function mapSummary(row: ExamRow): ExamSummary {
  return {
    id: row.id,
    elementoId: row.elemento_id,
    titulo: row.titulo,
    puntajeMaximo: row.puntaje_total,
    estadoReferencia: mapDbReferenceStatus(
      row.estado_referencia,
      row.incidencia_codigo,
    ),
    estadoCiclo: row.estado_ciclo,
    actualizadoEn: row.actualizado_en,
  };
}

@Injectable()
export class ExamsPostgresRepository implements ExamsRepositoryPort {
  constructor(private readonly databaseService: DatabaseService) {}

  requireCurrentTerm(scope: { sectionId: string } | { examId: string }): Promise<void> {
    return requireProcessingTerm(this.databaseService.sql, scope);
  }

  async isSectionOwner(teacherId: string, sectionId: string): Promise<boolean> {
    const db = this.databaseService.sql;
    const row = await db
      .prepare(
        `SELECT 1
         FROM paralelo p
         INNER JOIN docente_materia dm ON dm.id = p.docente_materia_id
         WHERE p.id = ? AND dm.docente_id = ?
         LIMIT 1`,
      )
      .get(sectionId, teacherId);
    return row !== undefined;
  }

  async itemBelongsToSection(
    teacherId: string,
    sectionId: string,
    itemId: string,
  ): Promise<boolean> {
    const db = this.databaseService.sql;
    const row = await db
      .prepare(
        `SELECT 1
         FROM elemento_competencia e
         INNER JOIN paralelo p ON p.id = e.paralelo_id
         INNER JOIN docente_materia dm ON dm.id = p.docente_materia_id
         WHERE e.id = ? AND e.paralelo_id = ? AND dm.docente_id = ?
         LIMIT 1`,
      )
      .get(itemId, sectionId, teacherId);
    return row !== undefined;
  }

  async listExamsBySection(
    teacherId: string,
    sectionId: string,
  ): Promise<ExamSummary[] | null> {
    const db = this.databaseService.sql;
    if (!(await this.isSectionOwner(teacherId, sectionId))) {
      return null;
    }

    const rows = (await db
      .prepare(
        `SELECT
           ex.id,
           ee.elemento_id,
           ex.titulo,
           ex.puntaje_total,
           ex.estado_referencia,
           ex.estado_ciclo,
           ex.incidencia_codigo,
           ex.incidencia_mensaje,
           ex.incidencia_reintentable,
           ex.actualizado_en
         FROM examen ex
         INNER JOIN (
           SELECT DISTINCT ON (examen_id) examen_id, elemento_id
           FROM examen_elemento
           ORDER BY examen_id, elemento_id
         ) ee ON ee.examen_id = ex.id
         WHERE ex.paralelo_id = ?
         ORDER BY ex.actualizado_en DESC, ex.id ASC`,
      )
      .all(sectionId)) as ExamRow[];

    return rows.map(mapSummary);
  }

  async isExamOwner(
    teacherId: string,
    sectionId: string,
    examId: string,
  ): Promise<boolean> {
    return Boolean(
      await this.databaseService.sql
        .prepare(
          `SELECT 1
           FROM examen e
           INNER JOIN paralelo p ON p.id = e.paralelo_id
           INNER JOIN docente_materia dm ON dm.id = p.docente_materia_id
           WHERE e.id = ? AND p.id = ? AND dm.docente_id = ?
           LIMIT 1`,
        )
        .get(examId, sectionId, teacherId),
    );
  }

  async subscribeExamEvents(
    examId: string,
    onEvent: (event: ExamEvent) => void,
    onDisconnect?: () => void,
  ): Promise<() => void> {
    return await this.databaseService.subscribeChannel(
      EXAM_EVENTS_PG_CHANNEL,
      (payload) => {
        const event = parseExamEventPayload(payload, examId);
        if (event) {
          onEvent(event);
        }
      },
      onDisconnect,
    );
  }

  async previewWeightImpact(
    teacherId: string,
    sectionId: string,
    examId: string,
  ): Promise<WeightImpactPreview | null> {
    const db = this.databaseService.sql;
    try {
      const row = (await db
        .prepare(
          `SELECT
             ex.id AS examen_id,
             ex.titulo,
             ex.estado_ciclo,
             ex.puntaje_total,
             p.id AS paralelo_id,
             p.designacion,
             p.semestre_id,
             dm.id AS docente_materia_id,
             m.codigo AS materia_codigo,
             m.nombre AS materia_nombre
           FROM examen ex
           INNER JOIN paralelo p ON p.id = ex.paralelo_id
           INNER JOIN docente_materia dm ON dm.id = p.docente_materia_id
           INNER JOIN materia m ON m.id = dm.materia_id
           WHERE ex.id = ? AND p.id = ? AND dm.docente_id = ?
           LIMIT 1`,
        )
        .get(examId, sectionId, teacherId)) as
        | {
            examen_id: string;
            titulo: string;
            estado_ciclo: ExamCycleStatus;
            puntaje_total: number | null;
            paralelo_id: string;
            designacion: string;
            semestre_id: string;
            docente_materia_id: string;
            materia_codigo: string;
            materia_nombre: string;
          }
        | undefined;

      if (!row) {
        return null;
      }

      const currentTerm = (await db
        .prepare('SELECT id, periodo FROM semestre WHERE vigente = TRUE LIMIT 1')
        .get()) as { id: string; periodo: string } | undefined;

      const item: WeightImpactExamItem = {
        examenId: row.examen_id,
        titulo: row.titulo,
        paraleloId: row.paralelo_id,
        designacion: row.designacion,
        estadoCiclo: row.estado_ciclo,
        puntajeTotal: row.puntaje_total,
      };

      const isCurrentTerm = Boolean(
        currentTerm && currentTerm.id === row.semestre_id,
      );

      return {
        tipoCambio: 'PONDERACION_EXAMEN',
        docenteMateriaId: row.docente_materia_id,
        materia: {
          codigo: row.materia_codigo,
          nombre: row.materia_nombre,
        },
        semestreVigente: currentTerm
          ? { id: currentTerm.id, periodo: currentTerm.periodo }
          : null,
        afectados:
          isCurrentTerm && row.estado_ciclo !== 'CERRADO' ? [item] : [],
        excluidosCerrados:
          isCurrentTerm && row.estado_ciclo === 'CERRADO' ? [item] : [],
      };
    } catch (error) {
      if (isDatabaseTemporarilyUnavailable(error)) {
        throw new ExamDependencyUnavailableError();
      }
      throw error;
    }
  }

  async prepareReferenceConfirmation(input: {
    readonly teacherId: string;
    readonly sectionId: string;
    readonly examId: string;
    readonly exerciseId: string;
    readonly baseVersionId: string;
    readonly key: string;
    readonly fingerprint: string;
    readonly hasCriterion: boolean;
  }): Promise<PrepareConfirmReferenceResult> {
    const db = this.databaseService.sql;
    const operationType = buildReferenceConfirmOperation(input.examId);
    try {
      const header = (await db
        .prepare(
          `SELECT ex.id, ex.estado_referencia, ex.referencia_version,
                  m.codigo AS materia_codigo, m.nombre AS materia_nombre
           FROM examen ex
           INNER JOIN paralelo p ON p.id = ex.paralelo_id
           INNER JOIN docente_materia dm ON dm.id = p.docente_materia_id
           INNER JOIN materia m ON m.id = dm.materia_id
           WHERE ex.id = ? AND p.id = ? AND dm.docente_id = ?
           LIMIT 1`,
        )
        .get(input.examId, input.sectionId, input.teacherId)) as
        | {
            id: string;
            estado_referencia: DbReferenceStatus;
            referencia_version: string | null;
            materia_codigo: string;
            materia_nombre: string;
          }
        | undefined;

      if (!header) {
        return { kind: 'missing' };
      }

      const replay = (await db
        .prepare(
          `SELECT huella_solicitud
           FROM clave_idempotencia
           WHERE docente_id = ? AND tipo_operacion = ? AND clave = ? AND expira_en > NOW()
           LIMIT 1`,
        )
        .get(input.teacherId, operationType, input.key)) as
        | { huella_solicitud: string }
        | undefined;

      if (replay) {
        return replay.huella_solicitud === input.fingerprint
          ? { kind: 'replay' }
          : { kind: 'key_reused' };
      }

      if (
        header.estado_referencia !== 'CONFIRMADA' ||
        !header.referencia_version
      ) {
        return { kind: 'unavailable' };
      }
      if (header.referencia_version !== input.baseVersionId) {
        return { kind: 'stale', versionId: header.referencia_version };
      }

      const exercises = (await db
        .prepare(
          `SELECT ej.id, ej.clave_ejercicio, ej.etiqueta_ejercicio, ej.enunciado_latex,
                  ec.nombre AS elemento_nombre,
                  op.clave_almacenamiento AS solucion_clave,
                  op.sha256 AS solucion_sha256
           FROM ejercicio ej
           INNER JOIN elemento_competencia ec ON ec.id = ej.elemento_id
           LEFT JOIN objeto_privado op
             ON op.id = ej.solucion_objeto_id AND op.estado = 'CONFIRMADO'
           WHERE ej.examen_id = ?
           ORDER BY ej.orden ASC`,
        )
        .all(input.examId)) as Array<{
        id: string;
        clave_ejercicio: string;
        etiqueta_ejercicio: string;
        enunciado_latex: string;
        elemento_nombre: string;
        solucion_clave: string | null;
        solucion_sha256: string | null;
      }>;

      const target = exercises.find((item) => item.id === input.exerciseId);
      if (!target) {
        return { kind: 'missing' };
      }

      if (input.hasCriterion) {
        const identities = exercises.map((item) => {
          const { key, parentKey } = identifyReferenceExercise(
            item.etiqueta_ejercicio,
          );
          return { id: item.id, claveEjercicio: key, clavePadre: parentKey };
        });
        const targetIdentity = identities.find(
          (item) => item.id === input.exerciseId,
        )!;
        if (parentExerciseKeys(identities).has(targetIdentity.claveEjercicio)) {
          return { kind: 'grouping_exercise' };
        }
      }

      const cleanStatement = target.enunciado_latex.trim();
      return {
        kind: 'ready',
        exerciseKey: target.clave_ejercicio,
        exerciseLabel: target.etiqueta_ejercicio,
        subjectCode: header.materia_codigo,
        subjectName: header.materia_nombre,
        competencyElement: target.elemento_nombre,
        currentSolutionStorageKey: target.solucion_clave,
        currentSolutionSha256: target.solucion_sha256,
        ...(cleanStatement && cleanStatement !== target.etiqueta_ejercicio
          ? { statementLatex: cleanStatement }
          : {}),
      };
    } catch (error) {
      if (isDatabaseTemporarilyUnavailable(error)) {
        throw new ExamDependencyUnavailableError();
      }
      throw error;
    }
  }

  async commitReferenceConfirmation(input: {
    readonly teacherId: string;
    readonly sectionId: string;
    readonly examId: string;
    readonly exerciseId: string;
    readonly baseVersionId: string;
    readonly newVersionId: string;
    readonly solutionObjectId: string;
    readonly normalizedStatementLatex?: string;
    readonly key: string;
    readonly fingerprint: string;
    readonly criterion?: ResultCriterion | null;
    readonly nowIso: string;
  }): Promise<CommitConfirmReferenceResult> {
    const db = this.databaseService.sql;
    const operationType = buildReferenceConfirmOperation(input.examId);
    try {
      return await db.transaction(
        async (): Promise<CommitConfirmReferenceResult> => {
          const header = (await db
            .prepare(
              `SELECT ex.id, ex.estado_referencia, ex.referencia_version
               FROM examen ex
               INNER JOIN paralelo p ON p.id = ex.paralelo_id
               INNER JOIN docente_materia dm ON dm.id = p.docente_materia_id
               WHERE ex.id = ? AND p.id = ? AND dm.docente_id = ?
               FOR UPDATE OF ex`,
            )
            .get(input.examId, input.sectionId, input.teacherId)) as
            | {
                id: string;
                estado_referencia: DbReferenceStatus;
                referencia_version: string | null;
              }
            | undefined;

          if (!header) {
            await scheduleUnconfirmedObjectCleanupTx(
              db,
              input.solutionObjectId,
              input.nowIso,
            );
            return { kind: 'missing' };
          }

          const replay = (await db
            .prepare(
              `SELECT huella_solicitud
               FROM clave_idempotencia
               WHERE docente_id = ? AND tipo_operacion = ? AND clave = ? AND expira_en > NOW()
               LIMIT 1`,
            )
            .get(input.teacherId, operationType, input.key)) as
            | { huella_solicitud: string }
            | undefined;

          if (replay) {
            await scheduleUnconfirmedObjectCleanupTx(
              db,
              input.solutionObjectId,
              input.nowIso,
            );
            return replay.huella_solicitud === input.fingerprint
              ? { kind: 'replay' }
              : { kind: 'key_reused' };
          }

          await requireProcessingTerm(db, { sectionId: input.sectionId }, true);
          if (
            header.estado_referencia !== 'CONFIRMADA' ||
            !header.referencia_version
          ) {
            await scheduleUnconfirmedObjectCleanupTx(
              db,
              input.solutionObjectId,
              input.nowIso,
            );
            return { kind: 'unavailable' };
          }

          if (header.referencia_version !== input.baseVersionId) {
            await scheduleUnconfirmedObjectCleanupTx(
              db,
              input.solutionObjectId,
              input.nowIso,
            );
            return { kind: 'stale', versionId: header.referencia_version };
          }

          // Comparison publication takes a shared lock on this same exam.
          // Once graded, pending reports and selective revalidations need the unchanged exercise rows.
          const pendingReport = await db.prepare(
            `SELECT 1 FROM cuadernillo c
             JOIN trabajo_cola t ON t.referencia_entidad_id=c.id
             WHERE c.examen_id=? AND t.tipo='PROCESAR_CUADERNILLO'
               AND (
                 t.etapa_cuadernillo='GENERANDO_PDF'
                 OR (
                   t.etapa_cuadernillo='COMPARANDO'
                   AND EXISTS (
                     SELECT 1 FROM paso_desarrollo pd
                     WHERE pd.cuadernillo_id=c.id AND pd.tipo_error_codigo='REVALIDACION_PENDIENTE'
                   )
                 )
               )
               AND (t.estado IN ('EN_COLA','PROCESANDO')
                 OR (t.estado='FALLIDO' AND c.incidencia_reintentable AND t.intentos<t.max_intentos))
             LIMIT 1`,
          ).get(input.examId);
          if (pendingReport) {
            await scheduleUnconfirmedObjectCleanupTx(db, input.solutionObjectId, input.nowIso);
            return { kind: 'report_pending' };
          }

          const exercises = (await db
            .prepare(
              `SELECT id, etiqueta_ejercicio, resultado_esperado_latex, puntaje_maximo
               FROM ejercicio
               WHERE examen_id = ?
               ORDER BY orden ASC`,
            )
            .all(input.examId)) as Array<{
            id: string;
            etiqueta_ejercicio: string;
            resultado_esperado_latex: string | null;
            puntaje_maximo: number | null;
          }>;

          const target = exercises.find((item) => item.id === input.exerciseId);
          if (!target) {
            await scheduleUnconfirmedObjectCleanupTx(
              db,
              input.solutionObjectId,
              input.nowIso,
            );
            return { kind: 'missing' };
          }

          if (input.criterion) {
            const identities = exercises.map((item) => {
              const { key, parentKey } = identifyReferenceExercise(
                item.etiqueta_ejercicio,
              );
              return {
                id: item.id,
                claveEjercicio: key,
                clavePadre: parentKey,
              };
            });
            const targetIdentity = identities.find(
              (item) => item.id === input.exerciseId,
            )!;
            if (
              parentExerciseKeys(identities).has(targetIdentity.claveEjercicio)
            ) {
              await scheduleUnconfirmedObjectCleanupTx(
                db,
                input.solutionObjectId,
                input.nowIso,
              );
              return { kind: 'grouping_exercise' };
            }
          }

          const confirmedObj = await db
            .prepare(
              `UPDATE objeto_privado
               SET estado = 'CONFIRMADO', confirmado_en = ?
               WHERE id = ? AND estado = 'PENDIENTE' AND reconciliacion_en IS NULL`,
            )
            .run(input.nowIso, input.solutionObjectId);

          if (confirmedObj.changes !== 1) {
            await scheduleUnconfirmedObjectCleanupTx(
              db,
              input.solutionObjectId,
              input.nowIso,
            );
            return { kind: 'object_expired' };
          }

          const nextExpected =
            input.criterion === undefined
              ? target.resultado_esperado_latex
              : (input.criterion?.resultadoEsperado ?? null);
          const nextMax =
            input.criterion === undefined
              ? target.puntaje_maximo
              : (input.criterion?.puntajeMaximo ?? null);

          await db
            .prepare(
              `UPDATE ejercicio
               SET solucion_objeto_id = ?,
                   enunciado_latex = COALESCE(?, enunciado_latex),
                   resultado_esperado_latex = ?,
                   puntaje_maximo = ?,
                   confirmado_en = ?
               WHERE id = ? AND examen_id = ?`,
            )
            .run(
              input.solutionObjectId,
              input.normalizedStatementLatex ?? null,
              nextExpected,
              nextMax,
              input.nowIso,
              input.exerciseId,
              input.examId,
            );

          await db
            .prepare(
              `UPDATE examen
               SET referencia_version = ?,
                   actualizado_en = ?
               WHERE id = ?`,
            )
            .run(input.newVersionId, input.nowIso, input.examId);

          // Revoke only active initial comparisons. Keep their page checkpoints and
          // the same job. Selective revalidations, finished booklets and teacher decisions are pinned.
          await db.prepare(
            `WITH interrupted AS (
               UPDATE trabajo_cola t SET estado='EN_COLA', intentos=0,
                 lease_token=NULL, lease_expira_en=NULL, disponible_en=?, actualizado_en=?
               FROM cuadernillo c
               WHERE c.examen_id=? AND t.referencia_entidad_id=c.id
                 AND t.tipo='PROCESAR_CUADERNILLO' AND t.etapa_cuadernillo='COMPARANDO'
                 AND t.estado IN ('EN_COLA','PROCESANDO')
                 AND NOT EXISTS (
                   SELECT 1 FROM paso_desarrollo pd
                   WHERE pd.cuadernillo_id=c.id AND pd.tipo_error_codigo='REVALIDACION_PENDIENTE'
                 )
               RETURNING t.referencia_entidad_id
             )
             UPDATE cuadernillo SET referencia_version_comparada=NULL,
               rubrica_objeto_comparada_id=NULL,
               estado_proceso='EN_COLA', actualizado_en=?
             WHERE id IN (SELECT referencia_entidad_id FROM interrupted)`,
          ).run(input.nowIso, input.nowIso, input.examId, input.nowIso);

          await db
            .prepare(
              `INSERT INTO clave_idempotencia (
                 docente_id,
                 tipo_operacion,
                 clave,
                 huella_solicitud,
                 recurso_id,
                 creado_en
               ) VALUES (?, ?, ?, ?, ?, ?)`,
            )
            .run(
              input.teacherId,
              operationType,
              input.key,
              input.fingerprint,
              input.newVersionId,
              input.nowIso,
            );

          return { kind: 'confirmed' };
        },
      );
    } catch (error) {
      if (isDatabaseTemporarilyUnavailable(error)) {
        throw new ExamDependencyUnavailableError();
      }
      throw error;
    }
  }

  async getExamDetailRecord(
    teacherId: string,
    sectionId: string,
    examId: string,
  ): Promise<StoredExamDetailRecord | null> {
    const db = this.databaseService.sql;
    try {
      const row = (await db
        .prepare(
          `SELECT
             ex.id,
             ee.elemento_id,
             ex.titulo,
             ex.puntaje_total,
             ex.estado_referencia,
             ex.estado_ciclo,
             ex.incidencia_codigo,
             ex.incidencia_mensaje,
             ex.incidencia_reintentable,
             ex.actualizado_en,
             ex.referencia_version,
             tc.intentos AS trabajo_intentos,
             tc.max_intentos AS trabajo_max_intentos
           FROM examen ex
           INNER JOIN paralelo p ON p.id = ex.paralelo_id
           INNER JOIN docente_materia dm ON dm.id = p.docente_materia_id
           INNER JOIN (
             SELECT DISTINCT ON (examen_id) examen_id, elemento_id
             FROM examen_elemento
             ORDER BY examen_id, elemento_id
           ) ee ON ee.examen_id = ex.id
           LEFT JOIN trabajo_cola tc
             ON tc.referencia_entidad_id = ex.id AND tc.tipo = ?
           WHERE ex.id = ? AND ex.paralelo_id = ? AND dm.docente_id = ?
           LIMIT 1`,
        )
        .get(
          EXAM_REFERENCE_JOB_TYPE,
          examId,
          sectionId,
          teacherId,
        )) as ExamDetailHeaderRow | undefined;

      if (!row) {
        return null;
      }

      const issue: ProcessingIssue[] = [];
      if (row.incidencia_codigo && row.incidencia_mensaje) {
        const withinLimit =
          row.trabajo_intentos !== null && row.trabajo_max_intentos !== null
            ? row.trabajo_intentos < row.trabajo_max_intentos
            : row.incidencia_reintentable;
        const retryable =
          row.estado_referencia === 'FALLIDA' &&
          row.incidencia_reintentable &&
          withinLimit;
        issue.push({
          codigo: row.incidencia_codigo,
          mensaje: row.incidencia_mensaje,
          reintentable: retryable,
        });
      }

      const exerciseRows =
        row.estado_referencia === 'CONFIRMADA' && row.referencia_version
          ? ((await db
              .prepare(
                `SELECT
                   ej.id,
                   ej.orden,
                   ej.clave_ejercicio,
                   ej.etiqueta_ejercicio,
                   ej.enunciado_latex,
                   ej.grupo_rubrica_codigo,
                   ej.solucion_objeto_id,
                   op.clave_almacenamiento AS solucion_clave,
                   op.sha256 AS solucion_sha256,
                   ej.resultado_esperado_latex,
                   ej.puntaje_maximo
                 FROM ejercicio ej
                 LEFT JOIN objeto_privado op
                   ON op.id = ej.solucion_objeto_id AND op.estado = 'CONFIRMADO'
                 WHERE ej.examen_id = ?
                 ORDER BY ej.orden ASC`,
              )
              .all(examId)) as ExerciseJoinRow[])
          : [];

      const exercises: StoredExerciseSolutionRecord[] = exerciseRows.map(
        (ej) => ({
          ejercicioId: ej.id,
          orden: ej.orden,
          claveEjercicio: ej.clave_ejercicio,
          etiquetaEjercicio: ej.etiqueta_ejercicio,
          enunciadoLatex: ej.enunciado_latex,
          grupoRubricaCodigo: ej.grupo_rubrica_codigo,
          solucionObjetoId: ej.solucion_objeto_id,
          solucionStorageKey: ej.solucion_clave,
          solucionSha256: ej.solucion_sha256,
          resultadoEsperado: ej.resultado_esperado_latex,
          puntajeMaximo: ej.puntaje_maximo,
        }),
      );

      const summary = mapSummary(row);
      return {
        ...summary,
        referenciaVersion:
          summary.estadoReferencia === 'LISTA' ? row.referencia_version : null,
        ejercicios: exercises,
        incidencia: issue,
      };
    } catch (error) {
      if (isDatabaseTemporarilyUnavailable(error)) {
        throw new ExamDependencyUnavailableError();
      }
      throw error;
    }
  }

  async getStatementMetadata(
    teacherId: string,
    sectionId: string,
    examId: string,
  ): Promise<StatementDownloadMetadata | null> {
    const db = this.databaseService.sql;
    const row = (await db
      .prepare(
        `SELECT
           ex.id AS examen_id,
           op.clave_almacenamiento,
           op.mime_type,
           op.tamano_bytes
         FROM examen ex
         INNER JOIN paralelo p ON p.id = ex.paralelo_id
         INNER JOIN docente_materia dm ON dm.id = p.docente_materia_id
         INNER JOIN objeto_privado op ON op.id = ex.objeto_enunciado_id
         WHERE ex.id = ?
           AND ex.paralelo_id = ?
           AND dm.docente_id = ?
           AND op.estado = 'CONFIRMADO'
         LIMIT 1`,
      )
      .get(examId, sectionId, teacherId)) as
      | {
          examen_id: string;
          clave_almacenamiento: string;
          mime_type: StatementMimeType;
          tamano_bytes: number;
        }
      | undefined;

    if (!row) {
      return null;
    }

    return {
      examId: row.examen_id,
      storageKey: row.clave_almacenamiento,
      mimeType: row.mime_type,
      sizeBytes: row.tamano_bytes,
    };
  }

  async findIdempotencyExam(
    teacherId: string,
    idempotencyKey: string,
  ): Promise<ExamIdempotencyHit | null> {
    const db = this.databaseService.sql;
    const row = (await db
      .prepare(
        `SELECT
           ci.huella_solicitud,
           ex.id,
           ee.elemento_id,
           ex.titulo,
           ex.puntaje_total,
           ex.estado_referencia,
           ex.estado_ciclo,
           ex.incidencia_codigo,
           ex.incidencia_mensaje,
           ex.incidencia_reintentable,
           ex.actualizado_en
         FROM clave_idempotencia ci
         INNER JOIN examen ex ON ex.id = ci.recurso_id
         INNER JOIN (
           SELECT DISTINCT ON (examen_id) examen_id, elemento_id
           FROM examen_elemento
           ORDER BY examen_id, elemento_id
         ) ee ON ee.examen_id = ex.id
         WHERE ci.docente_id = ?
           AND ci.tipo_operacion = ?
           AND ci.clave = ?
           AND ci.expira_en > NOW()
         LIMIT 1`,
      )
      .get(teacherId, EXAM_IDEMPOTENCY_OPERATION, idempotencyKey)) as
      | (ExamRow & { huella_solicitud: string })
      | undefined;

    if (!row) {
      return null;
    }

    return {
      requestFingerprint: row.huella_solicitud,
      exam: mapSummary(row),
    };
  }

  async registerPendingObject(input: RegisterPendingObjectInput): Promise<void> {
    const db = this.databaseService.sql;
    try {
      await db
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
             confirmado_en,
             reconciliacion_en
           ) VALUES (?, ?, ?, ?, ?, ?, 'PENDIENTE', ?, NULL, NULL)`,
        )
        .run(
          input.id,
          input.purpose ?? 'ENUNCIADO_PDF',
          input.storageKey,
          input.mimeType,
          input.sizeBytes,
          input.sha256,
          input.createdAt,
        );
    } catch (error) {
      if (isDatabaseTemporarilyUnavailable(error)) {
        throw new ExamDependencyUnavailableError(
          'La base de datos esta temporalmente ocupada. Intente nuevamente.',
        );
      }
      throw error;
    }
  }

  async registerPendingObjectsBatch(
    inputs: readonly RegisterPendingObjectInput[],
  ): Promise<void> {
    if (inputs.length === 0) {
      return;
    }
    const db = this.databaseService.sql;
    try {
      await db.transaction(async () => {
        const stmt = db.prepare(
          `INSERT INTO objeto_privado (
             id,
             proposito,
             clave_almacenamiento,
             mime_type,
             tamano_bytes,
             sha256,
             estado,
             creado_en,
             confirmado_en,
             reconciliacion_en
           ) VALUES (?, ?, ?, ?, ?, ?, 'PENDIENTE', ?, NULL, NULL)`,
        );
        for (const item of inputs) {
          await stmt.run(
            item.id,
            item.purpose ?? 'SOLUCION_EJERCICIO',
            item.storageKey,
            item.mimeType,
            item.sizeBytes,
            item.sha256,
            item.createdAt,
          );
        }
      });
    } catch (error) {
      if (isDatabaseTemporarilyUnavailable(error)) {
        throw new ExamDependencyUnavailableError(
          'La base de datos esta temporalmente ocupada. Intente nuevamente.',
        );
      }
      throw error;
    }
  }

  async scheduleUnconfirmedObjectCleanup(
    objectId: string,
    nowIso: string,
  ): Promise<void> {
    const db = this.databaseService.sql;
    try {
      await scheduleUnconfirmedObjectCleanupTx(db, objectId, nowIso);
    } catch (error) {
      if (isDatabaseTemporarilyUnavailable(error)) {
        throw new ExamDependencyUnavailableError(
          'La base de datos esta temporalmente ocupada. Intente nuevamente.',
        );
      }
      throw error;
    }
  }

  async markObjectDeleted(
    objectId: string,
    expectedReconciliationAt?: string,
  ): Promise<void> {
    const db = this.databaseService.sql;
    if (expectedReconciliationAt !== undefined) {
      await db
        .prepare(
          `UPDATE objeto_privado
           SET estado = 'ELIMINADO', eliminado_en = ?
           WHERE id = ?
             AND estado = 'PENDIENTE'
             AND reconciliacion_en = ?`,
        )
        .run(expectedReconciliationAt, objectId, expectedReconciliationAt);
      return;
    }
    await db
      .prepare(
        `UPDATE objeto_privado
         SET estado = 'ELIMINADO', eliminado_en = NOW()
         WHERE id = ? AND estado = 'PENDIENTE'`,
      )
      .run(objectId);
  }

  async confirmExamWithJob(
    input: ConfirmExamWithJobInput,
  ): Promise<ConfirmExamWithJobResult> {
    const db = this.databaseService.sql;
    try {
      return await db.transaction(async (): Promise<ConfirmExamWithJobResult> => {
        const existingOwner = await db
          .prepare(
            `SELECT 1
             FROM paralelo p
             INNER JOIN docente_materia dm ON dm.id = p.docente_materia_id
             WHERE p.id = ? AND dm.docente_id = ?
             LIMIT 1`,
          )
          .get(input.sectionId, input.teacherId);
        if (!existingOwner) {
          await scheduleUnconfirmedObjectCleanupTx(
            db,
            input.statementObjectId,
            input.nowIso,
          );
          return { result: 'NO_ENCONTRADO' };
        }

        const existingKey = (await db
          .prepare(
            `SELECT
               ci.huella_solicitud,
               ex.id,
               ee.elemento_id,
               ex.titulo,
               ex.puntaje_total,
               ex.estado_referencia,
               ex.estado_ciclo,
               ex.incidencia_codigo,
               ex.incidencia_mensaje,
               ex.incidencia_reintentable,
               ex.actualizado_en
             FROM clave_idempotencia ci
             INNER JOIN examen ex ON ex.id = ci.recurso_id
             INNER JOIN (
               SELECT DISTINCT ON (examen_id) examen_id, elemento_id
               FROM examen_elemento
               ORDER BY examen_id, elemento_id
             ) ee ON ee.examen_id = ex.id
             WHERE ci.docente_id = ?
               AND ci.tipo_operacion = ?
               AND ci.clave = ?
               AND ci.expira_en > NOW()
             LIMIT 1`,
          )
          .get(
            input.teacherId,
            EXAM_IDEMPOTENCY_OPERATION,
            input.idempotencyKey,
          )) as (ExamRow & { huella_solicitud: string }) | undefined;

        if (existingKey) {
          await scheduleUnconfirmedObjectCleanupTx(
            db,
            input.statementObjectId,
            input.nowIso,
          );
          if (existingKey.huella_solicitud === input.requestFingerprint) {
            return {
              result: 'REPLAY',
              exam: mapSummary(existingKey),
            };
          }
          return { result: 'CLAVE_REUTILIZADA' };
        }

        await requireProcessingTerm(db, { sectionId: input.sectionId }, true);
        const itemOk = await db
          .prepare(
            'SELECT 1 FROM elemento_competencia WHERE id = ? AND paralelo_id = ? LIMIT 1',
          )
          .get(input.itemId, input.sectionId);
        if (!itemOk) {
          await scheduleUnconfirmedObjectCleanupTx(
            db,
            input.statementObjectId,
            input.nowIso,
          );
          return { result: 'NO_ENCONTRADO' };
        }

        const updatedObject = await db
          .prepare(
            `UPDATE objeto_privado
             SET estado = 'CONFIRMADO', confirmado_en = ?
             WHERE id = ? AND estado = 'PENDIENTE' AND reconciliacion_en IS NULL`,
          )
          .run(input.nowIso, input.statementObjectId);
        if (updatedObject.changes !== 1) {
          await scheduleUnconfirmedObjectCleanupTx(
            db,
            input.statementObjectId,
            input.nowIso,
          );
          return { result: 'OBJETO_EXPIRADO' };
        }

        await db
          .prepare(
            `INSERT INTO examen (
               id,
               paralelo_id,
               tipo,
               objeto_enunciado_id,
               titulo,
               puntaje_total,
               estado_referencia,
               estado_ciclo,
               incidencia_codigo,
               incidencia_mensaje,
               incidencia_reintentable,
               creado_en,
               actualizado_en
             ) VALUES (?, ?, 'REGULAR', ?, ?, ?, 'EN_COLA', 'ABIERTO', NULL, NULL, FALSE, ?, ?)`,
          )
          .run(
            input.examId,
            input.sectionId,
            input.statementObjectId,
            input.title,
            input.maximumScore,
            input.nowIso,
            input.nowIso,
          );

        await db
          .prepare(
            `INSERT INTO examen_elemento (examen_id, elemento_id)
             VALUES (?, ?)`,
          )
          .run(input.examId, input.itemId);

        await db
          .prepare(
            `INSERT INTO clave_idempotencia (
               docente_id,
               tipo_operacion,
               clave,
               huella_solicitud,
               recurso_id,
               creado_en
             ) VALUES (?, ?, ?, ?, ?, ?)`,
          )
          .run(
            input.teacherId,
            EXAM_IDEMPOTENCY_OPERATION,
            input.idempotencyKey,
            input.requestFingerprint,
            input.examId,
            input.nowIso,
          );

        await db
          .prepare(
            `INSERT INTO trabajo_cola (
               id,
               tipo,
               referencia_entidad_id,
               estado,
               intentos,
               max_intentos,
               lease_token,
               lease_expira_en,
               disponible_en,
               ultimo_error_codigo,
               creado_en,
               actualizado_en
             ) VALUES (?, ?, ?, 'EN_COLA', 0, ?, NULL, NULL, ?, NULL, ?, ?)`,
          )
          .run(
            input.jobId,
            EXAM_REFERENCE_JOB_TYPE,
            input.examId,
            input.maxAttempts,
            input.nowIso,
            input.nowIso,
            input.nowIso,
          );

        return {
          result: 'CREADO',
          exam: {
            id: input.examId,
            elementoId: input.itemId,
            titulo: input.title,
            puntajeMaximo: input.maximumScore,
            estadoReferencia: 'EN_COLA',
            estadoCiclo: 'ABIERTO',
            actualizadoEn: input.nowIso,
          },
        };
      });
    } catch (error) {
      if (isDatabaseTemporarilyUnavailable(error)) {
        throw new ExamDependencyUnavailableError(
          'La base de datos esta temporalmente ocupada. Intente nuevamente.',
        );
      }
      throw error;
    }
  }

  async requestRetryReference(
    teacherId: string,
    sectionId: string,
    examId: string,
    nowIso: string,
  ): Promise<RequestRetryResult> {
    const db = this.databaseService.sql;
    try {
      return await db.transaction(async (): Promise<RequestRetryResult> => {
        const row = (await db
          .prepare(
            `SELECT
               ex.id,
               ee.elemento_id,
               ex.titulo,
               ex.puntaje_total,
               ex.estado_referencia,
               ex.estado_ciclo,
               ex.incidencia_codigo,
               ex.incidencia_mensaje,
               ex.incidencia_reintentable,
               ex.actualizado_en,
               tc.id AS trabajo_id,
               tc.intentos AS trabajo_intentos,
               tc.max_intentos AS trabajo_max_intentos
             FROM examen ex
             INNER JOIN paralelo p ON p.id = ex.paralelo_id
             INNER JOIN docente_materia dm ON dm.id = p.docente_materia_id
             INNER JOIN (
               SELECT DISTINCT ON (examen_id) examen_id, elemento_id
               FROM examen_elemento
               ORDER BY examen_id, elemento_id
             ) ee ON ee.examen_id = ex.id
             LEFT JOIN trabajo_cola tc
               ON tc.referencia_entidad_id = ex.id AND tc.tipo = ?
             WHERE ex.id = ? AND ex.paralelo_id = ? AND dm.docente_id = ?
             LIMIT 1`,
          )
          .get(EXAM_REFERENCE_JOB_TYPE, examId, sectionId, teacherId)) as
          | (ExamRow & {
              trabajo_id: string | null;
              trabajo_intentos: number | null;
              trabajo_max_intentos: number | null;
            })
          | undefined;

        if (!row) {
          return { result: 'NO_ENCONTRADO' };
        }

        if (
          row.estado_referencia === 'EN_COLA' ||
          row.estado_referencia === 'PROCESANDO'
        ) {
          return {
            result: 'ACEPTADO',
            exam: mapSummary(row),
          };
        }

        await requireProcessingTerm(db, { sectionId }, true);
        const canRetry =
          row.estado_referencia === 'FALLIDA' &&
          row.incidencia_reintentable &&
          row.trabajo_id !== null &&
          row.trabajo_intentos !== null &&
          row.trabajo_max_intentos !== null &&
          row.trabajo_intentos < row.trabajo_max_intentos;

        if (!canRetry) {
          return { result: 'REINTENTO_NO_DISPONIBLE' };
        }

        await db
          .prepare(
            `UPDATE trabajo_cola
             SET estado = 'EN_COLA',
                 lease_token = NULL,
                 lease_expira_en = NULL,
                 disponible_en = ?,
                 actualizado_en = ?
             WHERE id = ? AND estado = 'FALLIDO'`,
          )
          .run(nowIso, nowIso, row.trabajo_id);

        await db
          .prepare(
            `UPDATE examen
             SET estado_referencia = 'EN_COLA',
                 incidencia_codigo = NULL,
                 incidencia_mensaje = NULL,
                 incidencia_reintentable = FALSE,
                 actualizado_en = ?
             WHERE id = ?`,
          )
          .run(nowIso, examId);

        return {
          result: 'ACEPTADO',
          exam: {
            id: row.id,
            elementoId: row.elemento_id,
            titulo: row.titulo,
            puntajeMaximo: row.puntaje_total,
            estadoReferencia: 'EN_COLA',
            estadoCiclo: row.estado_ciclo,
            actualizadoEn: nowIso,
          },
        };
      });
    } catch (error) {
      if (isDatabaseTemporarilyUnavailable(error)) {
        throw new ExamDependencyUnavailableError(
          'La base de datos esta temporalmente ocupada. Intente nuevamente.',
        );
      }
      throw error;
    }
  }

  async claimNextReferenceJob(
    nowIso: string,
    leaseSeconds: number,
  ): Promise<ClaimedReferenceJob | null> {
    const db = this.databaseService.sql;
    return await db.transaction(async (): Promise<ClaimedReferenceJob | null> => {
      for (;;) {
        const candidate = (await db
          .prepare(
            `SELECT id, referencia_entidad_id, estado, intentos, max_intentos
             FROM trabajo_cola
             WHERE tipo = ?
               AND (
                 (estado = 'EN_COLA' AND disponible_en <= ?)
                 OR (estado = 'PROCESANDO' AND lease_expira_en IS NOT NULL AND lease_expira_en <= ?)
               )
             ORDER BY disponible_en ASC, creado_en ASC
             FOR UPDATE SKIP LOCKED
             LIMIT 1`,
          )
          .get(EXAM_REFERENCE_JOB_TYPE, nowIso, nowIso)) as
          | JobCandidateRow
          | undefined;

        if (!candidate) {
          return null;
        }

        if (candidate.intentos >= candidate.max_intentos) {
          await db
            .prepare(
              `UPDATE trabajo_cola
               SET estado = 'FALLIDO',
                   lease_token = NULL,
                   lease_expira_en = NULL,
                   ultimo_error_codigo = 'DEPENDENCIA_TEMPORAL',
                   actualizado_en = ?
               WHERE id = ?`,
            )
            .run(nowIso, candidate.id);

          const updatedExam = await db
            .prepare(
              `UPDATE examen
               SET estado_referencia = 'FALLIDA',
                   incidencia_codigo = 'DEPENDENCIA_TEMPORAL',
                   incidencia_mensaje = 'Se agoto el limite de intentos para generar la solucion de referencia.',
                   incidencia_reintentable = FALSE,
                   actualizado_en = ?
               WHERE id = ? AND estado_referencia != 'CONFIRMADA'`,
            )
            .run(nowIso, candidate.referencia_entidad_id);

          if (updatedExam.changes === 1) {
            await resumeBookletsForReference(
              db,
              candidate.referencia_entidad_id,
              'FALLIDA',
              nowIso,
            );
          }
          continue;
        }

        const leaseToken = randomUUID();
        const leaseExpiresAt = addSecondsIso(nowIso, leaseSeconds);

        const claimed = (await db
          .prepare(
            `UPDATE trabajo_cola
             SET estado = 'PROCESANDO',
                 intentos = intentos + 1,
                 lease_token = ?,
                 lease_expira_en = ?,
                 actualizado_en = ?
             WHERE id = ?
               AND (
                 (estado = 'EN_COLA' AND disponible_en <= ?)
                 OR (estado = 'PROCESANDO' AND lease_expira_en IS NOT NULL AND lease_expira_en <= ?)
               )
             RETURNING id, referencia_entidad_id, intentos, max_intentos, lease_token`,
          )
          .get(
            leaseToken,
            leaseExpiresAt,
            nowIso,
            candidate.id,
            nowIso,
            nowIso,
          )) as
          | {
              id: string;
              referencia_entidad_id: string;
              intentos: number;
              max_intentos: number;
              lease_token: string;
            }
          | undefined;

        if (!claimed) {
          continue;
        }

        await db
          .prepare(
            `UPDATE examen
             SET estado_referencia = 'PROCESANDO',
                 incidencia_codigo = NULL,
                 incidencia_mensaje = NULL,
                 incidencia_reintentable = FALSE,
                 actualizado_en = ?
             WHERE id = ? AND estado_referencia != 'CONFIRMADA'`,
          )
          .run(nowIso, claimed.referencia_entidad_id);

        const examData = (await db
          .prepare(
            `SELECT
               ex.id AS examen_id,
               ee.elemento_id,
               ec.nombre AS elemento_nombre,
               m.codigo AS materia_codigo,
               m.nombre AS materia_nombre,
               ex.objeto_enunciado_id,
               ex.puntaje_total,
               op.clave_almacenamiento,
               op.mime_type,
               op.sha256
             FROM examen ex
             INNER JOIN paralelo p ON p.id = ex.paralelo_id
             INNER JOIN docente_materia dm ON dm.id = p.docente_materia_id
             INNER JOIN materia m ON m.id = dm.materia_id
             INNER JOIN (
               SELECT DISTINCT ON (examen_id) examen_id, elemento_id
               FROM examen_elemento
               ORDER BY examen_id, elemento_id
             ) ee ON ee.examen_id = ex.id
             INNER JOIN elemento_competencia ec ON ec.id = ee.elemento_id
             INNER JOIN objeto_privado op ON op.id = ex.objeto_enunciado_id
             WHERE ex.id = ?
             LIMIT 1`,
          )
          .get(claimed.referencia_entidad_id)) as
          | {
              examen_id: string;
              elemento_id: string;
              elemento_nombre: string;
              materia_codigo: string;
              materia_nombre: string;
              objeto_enunciado_id: string;
              puntaje_total: number | null;
              clave_almacenamiento: string;
              mime_type: StatementMimeType;
              sha256: string;
            }
          | undefined;

        if (!examData) {
          return null;
        }

        return {
          jobId: claimed.id,
          examId: examData.examen_id,
          itemId: examData.elemento_id,
          subject: {
            code: examData.materia_codigo,
            name: examData.materia_nombre,
          },
          competencyElement: examData.elemento_nombre,
          statementObjectId: examData.objeto_enunciado_id,
          storageKey: examData.clave_almacenamiento,
          mimeType: examData.mime_type,
          statementSha256: examData.sha256,
          maximumScore: examData.puntaje_total,
          attempts: claimed.intentos,
          maxAttempts: claimed.max_intentos,
          leaseToken: claimed.lease_token,
        };
      }
    });
  }

  async renewJobLease(
    jobId: string,
    leaseToken: string,
    leaseSeconds: number,
    nowIso: string,
  ): Promise<boolean> {
    const db = this.databaseService.sql;
    const nextExpiry = addSecondsIso(nowIso, leaseSeconds);
    const result = await db
      .prepare(
        `UPDATE trabajo_cola
         SET lease_expira_en = ?, actualizado_en = ?
         WHERE id = ?
           AND estado = 'PROCESANDO'
           AND lease_token = ?
           AND lease_expira_en IS NOT NULL
           AND lease_expira_en > ?`,
      )
      .run(nextExpiry, nowIso, jobId, leaseToken, nowIso);
    return result.changes === 1;
  }

  async completeReferenceJob(input: {
    readonly jobId: string;
    readonly leaseToken: string;
    readonly examId: string;
    readonly itemId: string;
    readonly referenceId: string;
    readonly modelo: string;
    readonly ejercicios: readonly PreparedSolvedExerciseRecord[];
    readonly nowIso: string;
  }): Promise<boolean> {
    const db = this.databaseService.sql;
    return await db.transaction(async (): Promise<boolean> => {
      await requireProcessingTerm(db, { examId: input.examId }, true);
      const updatedJob = await db
        .prepare(
          `UPDATE trabajo_cola
           SET estado = 'COMPLETADO',
               lease_token = NULL,
               lease_expira_en = NULL,
               ultimo_error_codigo = NULL,
               actualizado_en = ?
           WHERE id = ?
             AND estado = 'PROCESANDO'
             AND lease_token = ?
             AND lease_expira_en IS NOT NULL
             AND lease_expira_en > ?`,
        )
        .run(input.nowIso, input.jobId, input.leaseToken, input.nowIso);

      if (updatedJob.changes !== 1) {
        return false;
      }

      const existingExercises = await db
        .prepare('SELECT 1 FROM ejercicio WHERE examen_id = ? LIMIT 1')
        .get(input.examId);
      if (existingExercises) {
        return false;
      }

      const confirmObjStmt = db.prepare(
        `UPDATE objeto_privado
         SET estado = 'CONFIRMADO', confirmado_en = ?
         WHERE id = ? AND estado = 'PENDIENTE' AND reconciliacion_en IS NULL`,
      );
      const insertExerciseStmt = db.prepare(
        `INSERT INTO ejercicio (
           id,
           examen_id,
           elemento_id,
           grupo_rubrica_codigo,
           orden,
           clave_ejercicio,
           etiqueta_ejercicio,
           enunciado_latex,
           solucion_objeto_id,
           resultado_esperado_latex,
           puntaje_maximo,
           confirmado_en
         ) VALUES (?, ?, ?, 'GENERAL', ?, ?, ?, ?, ?, ?, ?, ?)`,
      );

      for (const exercise of input.ejercicios) {
        const confirmed = await confirmObjStmt.run(
          input.nowIso,
          exercise.solucionObjectId,
        );
        if (confirmed.changes !== 1) {
          return false;
        }
        await insertExerciseStmt.run(
          exercise.ejercicioId,
          input.examId,
          input.itemId,
          exercise.orden,
          exercise.claveEjercicio,
          exercise.etiquetaEjercicio,
          exercise.enunciadoLatex,
          exercise.solucionObjectId,
          exercise.resultadoEsperado,
          exercise.puntajeMaximo,
          input.nowIso,
        );
      }

      await db
        .prepare(
          `UPDATE examen
           SET estado_referencia = 'CONFIRMADA',
               referencia_version = ?,
               modelo_referencia = ?,
               incidencia_codigo = NULL,
               incidencia_mensaje = NULL,
               incidencia_reintentable = FALSE,
               actualizado_en = ?
           WHERE id = ?`,
        )
        .run(input.referenceId, input.modelo, input.nowIso, input.examId);

      await resumeBookletsForReference(
        db,
        input.examId,
        'CONFIRMADA',
        input.nowIso,
      );

      return true;
    });
  }

  async markReferenceJobIncomplete(input: {
    readonly jobId: string;
    readonly leaseToken: string;
    readonly examId: string;
    readonly mensaje: string;
    readonly nowIso: string;
  }): Promise<boolean> {
    const db = this.databaseService.sql;
    return await db.transaction(async (): Promise<boolean> => {
      const updatedJob = await db
        .prepare(
          `UPDATE trabajo_cola
           SET estado = 'REQUIERE_REVISION',
               lease_token = NULL,
               lease_expira_en = NULL,
               ultimo_error_codigo = 'REFERENCIA_INCOMPLETA',
               actualizado_en = ?
           WHERE id = ?
             AND estado = 'PROCESANDO'
             AND lease_token = ?
             AND lease_expira_en IS NOT NULL
             AND lease_expira_en > ?`,
        )
        .run(input.nowIso, input.jobId, input.leaseToken, input.nowIso);

      if (updatedJob.changes !== 1) {
        return false;
      }

      const updatedExam = await db
        .prepare(
          `UPDATE examen
           SET estado_referencia = 'POR_CONFIRMAR',
               incidencia_codigo = 'REFERENCIA_INCOMPLETA',
               incidencia_mensaje = ?,
               incidencia_reintentable = FALSE,
               actualizado_en = ?
           WHERE id = ? AND estado_referencia != 'CONFIRMADA'`,
        )
        .run(input.mensaje, input.nowIso, input.examId);

      if (updatedExam.changes === 1) {
        await resumeBookletsForReference(
          db,
          input.examId,
          'POR_CONFIRMAR',
          input.nowIso,
        );
      }

      return true;
    });
  }

  async markReferenceJobFailed(input: {
    readonly jobId: string;
    readonly leaseToken: string;
    readonly examId: string;
    readonly codigo: ProcessingIssueCode;
    readonly mensaje: string;
    readonly attempts: number;
    readonly maxAttempts: number;
    readonly nowIso: string;
  }): Promise<boolean> {
    const db = this.databaseService.sql;
    return await db.transaction(async (): Promise<boolean> => {
      const updatedJob = await db
        .prepare(
          `UPDATE trabajo_cola
           SET estado = 'FALLIDO',
               lease_token = NULL,
               lease_expira_en = NULL,
               ultimo_error_codigo = ?,
               actualizado_en = ?
           WHERE id = ?
             AND estado = 'PROCESANDO'
             AND lease_token = ?
             AND lease_expira_en IS NOT NULL
             AND lease_expira_en > ?`,
        )
        .run(
          input.codigo,
          input.nowIso,
          input.jobId,
          input.leaseToken,
          input.nowIso,
        );

      if (updatedJob.changes !== 1) {
        return false;
      }

      const retryable = input.attempts < input.maxAttempts;
      const updatedExam = await db
        .prepare(
          `UPDATE examen
           SET estado_referencia = 'FALLIDA',
               incidencia_codigo = ?,
               incidencia_mensaje = ?,
               incidencia_reintentable = ?,
               actualizado_en = ?
           WHERE id = ? AND estado_referencia != 'CONFIRMADA'`,
        )
        .run(
          input.codigo,
          input.mensaje,
          retryable,
          input.nowIso,
          input.examId,
        );

      if (updatedExam.changes === 1 && !retryable) {
        await resumeBookletsForReference(
          db,
          input.examId,
          'FALLIDA',
          input.nowIso,
        );
      }

      return true;
    });
  }

  async claimPendingObjectsForCleanup(
    cutoffIso: string,
    nowIso: string,
    limit: number,
  ): Promise<ReconcilablePendingObject[]> {
    const db = this.databaseService.sql;
    return await db.transaction(
      async (): Promise<ReconcilablePendingObject[]> => {
        const candidates = (await db
          .prepare(
            `SELECT op.id, op.clave_almacenamiento, op.reconciliacion_en
             FROM objeto_privado op
             WHERE op.estado = 'PENDIENTE'
               AND (
                 (
                   op.reconciliacion_en IS NULL
                   AND (
                     (op.reserva_expira_en IS NOT NULL AND op.reserva_expira_en <= ?)
                     OR (op.reserva_expira_en IS NULL AND op.creado_en <= ?)
                   )
                 )
                 OR (op.reconciliacion_en IS NOT NULL AND op.reconciliacion_en <= ?)
               )
             ORDER BY op.creado_en ASC
             FOR UPDATE SKIP LOCKED
             LIMIT ?`,
          )
          .all(nowIso, cutoffIso, cutoffIso, limit)) as Array<{
          id: string;
          clave_almacenamiento: string;
          reconciliacion_en: string | null;
        }>;

        if (candidates.length === 0) {
          return [];
        }

        const claimStmt = db.prepare(
          `UPDATE objeto_privado
           SET reconciliacion_en = ?
           WHERE id = ? AND estado = 'PENDIENTE'`,
        );

        const claimed: ReconcilablePendingObject[] = [];
        for (const row of candidates) {
          const res = await claimStmt.run(nowIso, row.id);
          if (res.changes === 1) {
            claimed.push({
              id: row.id,
              storageKey: row.clave_almacenamiento,
              alreadyClaimed: row.reconciliacion_en !== null,
              reconciliationAt: nowIso,
            });
          }
        }

        return claimed;
      },
    );
  }
}
