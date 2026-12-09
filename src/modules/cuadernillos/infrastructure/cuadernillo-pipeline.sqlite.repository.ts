import { Inject, Injectable } from '@nestjs/common';
import type Database from 'better-sqlite3';
import {
  DatabaseService,
  runImmediateTransaction,
} from '../../../database/database.service.js';
import type { EjercicioReferencia } from '../../examenes/application/types/examenes.types.js';
import { claveEjercicio } from '../application/comparador-aritmetico.js';
import type {
  CuadernilloPipelineRepository,
  PasoPagina,
  ResultadoComparacion,
  TranscripcionPagina,
} from '../application/ports/cuadernillo-pipeline.port.js';
import type { TrabajoCuadernilloReclamado } from '../application/ports/cuadernillos-repository.port.js';
import {
  TIPO_TRABAJO_PROCESAR_CUADERNILLO,
  type ObservacionFase1,
  type PasoTranscrito,
} from '../application/types/cuadernillos.types.js';
import {
  incidenciaLecturaDudosa,
  MENSAJE_LECTURA_DUDOSA,
} from '../application/validar-pipeline.js';

export const CONFIRMAR_OBJETO_INFORME_CUADERNILLO = Symbol(
  'CONFIRMAR_OBJETO_INFORME_CUADERNILLO',
);

export type ConfirmarObjetoInformeCuadernillo = (
  db: Database.Database,
  input: { cuadernilloId: string; objetoId: string; ahoraIso: string },
) => boolean;

const leaseVigente = `
  id = @trabajoId AND recurso_id = @cuadernilloId AND tipo = @tipo
  AND estado = 'PROCESANDO' AND lease_token = @leaseToken
  AND lease_expira_en > @ahoraIso AND etapa_cuadernillo = @etapa
`;

function parametrosLease(lease: TrabajoCuadernilloReclamado, ahoraIso: string) {
  return {
    trabajoId: lease.trabajoId,
    cuadernilloId: lease.cuadernilloId,
    tipo: TIPO_TRABAJO_PROCESAR_CUADERNILLO,
    leaseToken: lease.leaseToken,
    etapa: lease.etapa,
    ahoraIso,
  };
}

interface EntradaRow {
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
export class CuadernilloPipelineSqliteRepository implements CuadernilloPipelineRepository {
  constructor(
    private readonly database: DatabaseService,
    @Inject(CONFIRMAR_OBJETO_INFORME_CUADERNILLO)
    private readonly confirmarObjeto: ConfirmarObjetoInformeCuadernillo | null,
  ) {}

  paginasPendientes(cuadernilloId: string): number[] {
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
      .all(cuadernilloId)
      .map((fila) => fila.numero);
  }

  guardarCheckpoint(
    lease: TrabajoCuadernilloReclamado,
    pagina: number,
    resultado: TranscripcionPagina,
    ahoraIso: string,
  ): boolean {
    return (
      this.database
        .getConnection()
        .prepare(
          `
      INSERT INTO cuadernillo_transcripcion_pagina (cuadernillo_id, numero, modelo, pasos_json, creado_en)
      SELECT @cuadernilloId, @pagina, @modelo, @pasos, @ahoraIso FROM trabajo_cola
      WHERE ${leaseVigente}
      ON CONFLICT (cuadernillo_id, numero) DO NOTHING
    `,
        )
        .run({
          ...parametrosLease(lease, ahoraIso),
          pagina,
          modelo: resultado.modelo,
          pasos: JSON.stringify(resultado.pasos),
        }).changes === 1
    );
  }

  obtenerTranscripcion(cuadernilloId: string): PasoTranscrito[] {
    const paginas = this.database
      .getConnection()
      .prepare<[string], { numero: number; pasos_json: string }>(
        `
      SELECT numero, pasos_json FROM cuadernillo_transcripcion_pagina WHERE cuadernillo_id = ? ORDER BY numero
    `,
      )
      .all(cuadernilloId);
    const ultimoPorEjercicio = new Map<string, number>();
    return paginas.flatMap(({ numero, pasos_json }) =>
      (JSON.parse(pasos_json) as PasoPagina[]).map((entrada) => {
        const clave = claveEjercicio(entrada.ejercicio);
        const paso = (ultimoPorEjercicio.get(clave) ?? 0) + 1;
        ultimoPorEjercicio.set(clave, paso);
        return { ...entrada, pagina: numero, paso };
      }),
    );
  }

  obtenerEntrada(cuadernilloId: string) {
    const row = this.database
      .getConnection()
      .prepare<[string], EntradaRow>(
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
      .get(cuadernilloId);
    if (!row)
      throw new Error(
        'Faltan los datos del cuadernillo o su referencia vigente.',
      );
    const transcripcion = JSON.parse(
      row.transcripcion_json,
    ) as PasoTranscrito[];
    const observaciones = JSON.parse(
      row.observaciones_json,
    ) as ObservacionFase1[];
    return {
      referenciaId: row.referencia_id,
      informe: {
        cuadernilloId,
        version: row.version,
        paralelo: {
          materiaCodigo: row.materia_codigo,
          materiaNombre: row.materia_nombre,
          semestrePeriodo: row.semestre_periodo,
          designacion: row.designacion,
        },
        examen: { titulo: row.titulo, puntajeMaximo: row.puntaje_maximo },
        estudiante: { nombre: row.estudiante, correo: row.correo },
        referencia: JSON.parse(row.ejercicios_json) as EjercicioReferencia[],
        transcripcion,
        observaciones,
        puntajeEstimado: row.puntaje_estimado,
        incidencia: incidenciaLecturaDudosa(transcripcion, observaciones),
      },
    };
  }

  consolidarComparacion(
    lease: TrabajoCuadernilloReclamado,
    referenciaId: string,
    resultado: ResultadoComparacion,
    lecturaDudosa: boolean,
    ahoraIso: string,
  ): boolean {
    const db = this.database.getConnection();
    return runImmediateTransaction(db, () => {
      const job = db
        .prepare(
          `
        UPDATE trabajo_cola SET estado = 'EN_COLA', etapa_cuadernillo = 'GENERANDO_PDF',
          intentos = 0, lease_token = NULL, lease_expira_en = NULL, ultimo_error_codigo = NULL,
          disponible_en = @ahoraIso, actualizado_en = @ahoraIso
        WHERE ${leaseVigente}
      `,
        )
        .run(parametrosLease(lease, ahoraIso));
      if (job.changes !== 1) return false;

      db.prepare(
        `
        UPDATE cuadernillo SET estado = 'GENERANDO_PDF', referencia_comparada_id = ?,
          modelo_comparacion = ?, observaciones_json = ?, puntaje_estimado = ?,
          incidencia_codigo = ?, incidencia_mensaje = ?, incidencia_reintentable = 0, actualizado_en = ?
        WHERE id = ?
      `,
      ).run(
        referenciaId,
        resultado.modelo,
        JSON.stringify(resultado.observaciones),
        resultado.puntajeEstimado,
        lecturaDudosa ? 'LECTURA_DUDOSA' : null,
        lecturaDudosa ? MENSAJE_LECTURA_DUDOSA : null,
        ahoraIso,
        lease.cuadernilloId,
      );
      return true;
    });
  }

  consolidarInforme(
    lease: TrabajoCuadernilloReclamado,
    objetoId: string,
    lecturaDudosa: boolean,
    ahoraIso: string,
  ): boolean {
    const db = this.database.getConnection();
    return runImmediateTransaction(db, () => {
      const parametros = parametrosLease(lease, ahoraIso);
      const actual = db
        .prepare(`SELECT 1 FROM trabajo_cola WHERE ${leaseVigente}`)
        .get(parametros);
      if (
        !actual ||
        !this.confirmarObjeto?.(db, {
          cuadernilloId: lease.cuadernilloId,
          objetoId,
          ahoraIso,
        })
      )
        return false;

      db.prepare(
        `
        UPDATE trabajo_cola SET estado = 'COMPLETADO', lease_token = NULL, lease_expira_en = NULL,
          ultimo_error_codigo = NULL, actualizado_en = @ahoraIso WHERE ${leaseVigente}
      `,
      ).run(parametros);
      db.prepare(
        `
        UPDATE cuadernillo SET estado = 'LISTO', informe_disponible = 1, incidencia_reintentable = 0,
          incidencia_codigo = ?, incidencia_mensaje = ?, actualizado_en = ? WHERE id = ?
      `,
      ).run(
        lecturaDudosa ? 'LECTURA_DUDOSA' : null,
        lecturaDudosa ? MENSAJE_LECTURA_DUDOSA : null,
        ahoraIso,
        lease.cuadernilloId,
      );
      return true;
    });
  }
}
