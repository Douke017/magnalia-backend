import { Injectable } from '@nestjs/common';
import type Database from 'better-sqlite3';
import { DatabaseService } from '../../../database/database.service.js';
import type {
  EstadoInforme,
  IdentificarInforme,
  InformesRepositoryPort,
  ReservaInforme,
} from '../application/ports/informes-repository.port.js';

interface FilaInforme {
  estado: string;
  version: number;
  informeDisponible: 0 | 1;
  clave: string | null;
  tamanoBytes: number | null;
}

@Injectable()
export class InformesSqliteRepository implements InformesRepositoryPort {
  constructor(private readonly database: DatabaseService) {}

  reservarObjeto(reserva: ReservaInforme): void {
    this.database
      .getConnection()
      .prepare(
        `
      INSERT INTO objeto_privado (
        id, clave_almacenamiento, mime_type, tamano_bytes, sha256, estado, creado_en, reserva_expira_en
      ) VALUES (@id, @clave, 'application/pdf', @tamanoBytes, @sha256, 'PENDIENTE', @ahoraIso, @expiraIso)
    `,
      )
      .run(reserva);
  }

  buscarInforme(ids: IdentificarInforme): EstadoInforme | undefined {
    const row = this.database
      .getConnection()
      .prepare<[IdentificarInforme], FilaInforme>(
        `
      SELECT c.estado, c.version, c.informe_disponible AS informeDisponible,
             o.clave_almacenamiento AS clave, o.tamano_bytes AS tamanoBytes
      FROM cuadernillo c
      JOIN examen e ON e.id = c.examen_id
      JOIN paralelo p ON p.id = e.paralelo_id
      JOIN inscripcion i ON i.id = c.inscripcion_id AND i.paralelo_id = p.id
      LEFT JOIN informe_cuadernillo inf ON inf.cuadernillo_id = c.id
      LEFT JOIN objeto_privado o ON o.id = inf.objeto_id
        AND o.estado = 'CONFIRMADO' AND o.mime_type = 'application/pdf'
      WHERE c.id = @cuadernilloId AND e.id = @examenId
        AND p.id = @paraleloId AND p.docente_id = @docenteId
    `,
      )
      .get(ids);

    if (!row) return undefined;
    if (row.estado !== 'LISTO') return { estado: 'PENDIENTE' };
    if (
      !row.informeDisponible ||
      row.clave === null ||
      row.tamanoBytes === null ||
      !Number.isSafeInteger(row.version) ||
      row.version < 1
    ) {
      return { estado: 'INCONSISTENTE' };
    }
    return {
      estado: 'DISPONIBLE',
      clave: row.clave,
      tamanoBytes: row.tamanoBytes,
      version: row.version,
    };
  }
}

interface ConfirmarInformeParams {
  readonly cuadernilloId: string;
  readonly objetoId: string;
  readonly ahoraIso: string;
}

/**
 * Se ejecuta en la transacción inmediata que comprueba el lease y completa
 * el cuadernillo y su trabajo. Cualquier fallo posterior revierte este vínculo.
 */
export function confirmarInformeCuadernillo(
  db: Database.Database,
  params: ConfirmarInformeParams,
): boolean {
  if (!db.inTransaction) {
    throw new Error(
      'La confirmación del informe requiere la transacción del cuadernillo.',
    );
  }

  const confirmado = db
    .prepare(
      `
    UPDATE objeto_privado
    SET estado = 'CONFIRMADO', confirmado_en = @ahoraIso, reserva_expira_en = NULL
    WHERE id = @objetoId AND estado = 'PENDIENTE' AND reconciliacion_en IS NULL
      AND mime_type = 'application/pdf' AND reserva_expira_en > @ahoraIso
      AND clave_almacenamiento = 'informes/' || @cuadernilloId || '/' || @objetoId || '.pdf'
      AND EXISTS (
        SELECT 1 FROM cuadernillo WHERE id = @cuadernilloId AND estado = 'GENERANDO_PDF'
      )
      AND NOT EXISTS (
        SELECT 1 FROM informe_cuadernillo WHERE cuadernillo_id = @cuadernilloId
      )
  `,
    )
    .run(params);
  if (confirmado.changes === 0) return false;

  db.prepare(
    `
    INSERT INTO informe_cuadernillo (cuadernillo_id, objeto_id, creado_en)
    VALUES (@cuadernilloId, @objetoId, @ahoraIso)
  `,
  ).run(params);
  return true;
}
