import { Inject, Injectable } from '@nestjs/common';
import { isEmail, maxLength, minLength } from 'class-validator';
import {
  canonicalizeParaleloDesignacion,
  cleanDisplayText,
  isValidMateriaCodigo,
  isValidMateriaNombre,
  normalizeComparisonKey,
  normalizeEmail,
  normalizeMateriaCodigo,
} from '../../../common/validation/academic-normalization.js';
import {
  BASE_ACADEMICA_REPOSITORY_PORT,
  NOMINA_PARSER_PORT,
  type IBaseAcademicaRepository,
  type INominaFileParser,
} from './ports/base-academica.port.js';
import {
  ArchivoNominaGrandeError,
  NominaInvalidaError,
  RecursoAcademicoNoEncontradoError,
  SolicitudAcademicaInvalidaError,
  type AltaParaleloCommand,
  type ArchivoNominaEntrada,
  type ElementoLectura,
  type ErrorFilaNominaItem,
  type FilaNominaValidada,
  type InscripcionLectura,
  type ResultadoImportacionDomain,
  type SemestreLecturaCatalogo,
} from './types/base-academica.types.js';
import type { ParaleloLectura } from './types/paralelo-lectura.js';

export const NOMINA_MAX_FILAS_UTILES = 1000;
export const NOMINA_MAX_FILE_BYTES = 2 * 1024 * 1024;
export const MAX_ELEMENTOS_POR_PARALELO = 4;
const MAX_NOMBRE_LENGTH = 180;
const MAX_CORREO_LENGTH = 254;

@Injectable()
export class BaseAcademicaService {
  constructor(
    @Inject(BASE_ACADEMICA_REPOSITORY_PORT)
    private readonly repository: IBaseAcademicaRepository,
    @Inject(NOMINA_PARSER_PORT)
    private readonly nominaParser: INominaFileParser,
  ) {}

  listarSemestres(): SemestreLecturaCatalogo[] {
    return this.repository.listarSemestres();
  }

  crearORecuperarParalelo(command: AltaParaleloCommand): ParaleloLectura {
    const materiaCodigoNorm = normalizeMateriaCodigo(command.materiaCodigo);
    const materiaNombreLimpio = cleanDisplayText(command.materiaNombre);
    const designacionLimpia = canonicalizeParaleloDesignacion(
      command.designacion,
    );

    if (!isValidMateriaCodigo(materiaCodigoNorm)) {
      throw new SolicitudAcademicaInvalidaError(
        'El codigo de materia debe tener el formato SIGLA-NNN (3 letras en mayuscula, guion y 3 digitos, ej. MAT-101).',
      );
    }

    if (
      !minLength(materiaNombreLimpio, 1) ||
      !maxLength(materiaNombreLimpio, 200) ||
      !isValidMateriaNombre(materiaNombreLimpio)
    ) {
      throw new SolicitudAcademicaInvalidaError(
        'El nombre oficial de la materia solo admite letras, espacios y nivel romano opcional I-V (sin digitos arabigos).',
      );
    }

    if (!designacionLimpia) {
      throw new SolicitudAcademicaInvalidaError(
        'La designacion del paralelo debe estar en el rango "Paralelo 1" a "Paralelo 7".',
      );
    }

    return this.repository.crearORecuperarParalelo({
      docenteId: command.docenteId,
      semestreId: command.semestreId,
      materiaCodigoNorm,
      materiaNombreLimpio,
      materiaNombreNorm: normalizeComparisonKey(materiaNombreLimpio),
      designacionLimpia,
      designacionNorm: normalizeComparisonKey(designacionLimpia),
    });
  }

  listarElementos(docenteId: string, paraleloId: string): ElementoLectura[] {
    return this.repository.listarElementos(docenteId, paraleloId);
  }

  crearORecuperarElemento(
    docenteId: string,
    paraleloId: string,
    nombre: string,
  ): ElementoLectura {
    const nombreLimpio = cleanDisplayText(nombre);
    if (!minLength(nombreLimpio, 1) || !maxLength(nombreLimpio, 160)) {
      throw new SolicitudAcademicaInvalidaError(
        'El nombre del elemento debe contener entre 1 y 160 caracteres.',
      );
    }

    return this.repository.crearORecuperarElemento(
      docenteId,
      paraleloId,
      nombreLimpio,
      normalizeComparisonKey(nombreLimpio),
      MAX_ELEMENTOS_POR_PARALELO,
    );
  }

  eliminarElemento(
    docenteId: string,
    paraleloId: string,
    elementoId: string,
  ): void {
    this.repository.eliminarElemento(docenteId, paraleloId, elementoId);
  }

  listarNomina(docenteId: string, paraleloId: string): InscripcionLectura[] {
    return this.repository.listarNomina(docenteId, paraleloId);
  }

  async importarNomina(
    docenteId: string,
    paraleloId: string,
    archivo: ArchivoNominaEntrada,
  ): Promise<ResultadoImportacionDomain> {
    if (!this.repository.verificarTitularidadParalelo(docenteId, paraleloId)) {
      throw new RecursoAcademicoNoEncontradoError('Paralelo no encontrado.');
    }

    const filasCrudas = await this.nominaParser.parse(archivo);
    if (filasCrudas.length > NOMINA_MAX_FILAS_UTILES) {
      throw new ArchivoNominaGrandeError(
        'El archivo de nomina supera el limite maximo de 1.000 filas utiles.',
      );
    }

    if (filasCrudas.length === 0) {
      throw new NominaInvalidaError(
        [{ fila: 1, codigo: 'NOMINA_VACIA' }],
        'La nomina no contiene filas de estudiantes para importar.',
      );
    }

    const errores: ErrorFilaNominaItem[] = [];
    const filasValidasPorCorreo = new Map<string, FilaNominaValidada>();

    for (const filaCruda of filasCrudas) {
      const nombreLimpio = cleanDisplayText(filaCruda.nombre);
      const correoNorm = normalizeEmail(filaCruda.correo);

      let filaTieneError = false;
      if (
        !minLength(nombreLimpio, 1) ||
        !maxLength(nombreLimpio, MAX_NOMBRE_LENGTH)
      ) {
        errores.push({ fila: filaCruda.fila, codigo: 'NOMBRE_REQUERIDO' });
        filaTieneError = true;
      }

      if (
        !minLength(correoNorm, 1) ||
        !maxLength(correoNorm, MAX_CORREO_LENGTH) ||
        !isEmail(correoNorm)
      ) {
        errores.push({ fila: filaCruda.fila, codigo: 'CORREO_INVALIDO' });
        filaTieneError = true;
      }

      if (filaTieneError) {
        continue;
      }

      const nombreNorm = normalizeComparisonKey(nombreLimpio);
      const existenteEnLote = filasValidasPorCorreo.get(correoNorm);
      if (existenteEnLote) {
        if (existenteEnLote.nombreNorm !== nombreNorm) {
          errores.push({
            fila: filaCruda.fila,
            codigo: 'IDENTIDAD_EN_CONFLICTO',
          });
        }
        continue;
      }

      filasValidasPorCorreo.set(correoNorm, {
        fila: filaCruda.fila,
        nombreLimpio,
        nombreNorm,
        correoNorm,
      });
    }

    return this.repository.aplicarImportacionNomina(
      docenteId,
      paraleloId,
      Array.from(filasValidasPorCorreo.values()),
      errores,
    );
  }
}
