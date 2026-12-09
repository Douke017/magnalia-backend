import type { ParaleloLectura } from '../types/paralelo-lectura.js';
import type {
  ArchivoNominaEntrada,
  ElementoLectura,
  ErrorFilaNominaItem,
  FilaNominaCruda,
  FilaNominaValidada,
  InscripcionLectura,
  ResultadoImportacionDomain,
  SemestreLecturaCatalogo,
} from '../types/base-academica.types.js';

export const BASE_ACADEMICA_REPOSITORY_PORT = Symbol(
  'BASE_ACADEMICA_REPOSITORY_PORT',
);

export const NOMINA_PARSER_PORT = Symbol('NOMINA_PARSER_PORT');

export interface CrearParaleloRepoInput {
  readonly docenteId: string;
  readonly semestreId: string;
  readonly materiaCodigoNorm: string;
  readonly materiaNombreLimpio: string;
  readonly materiaNombreNorm: string;
  readonly designacionLimpia: string;
  readonly designacionNorm: string;
}

export interface IBaseAcademicaRepository {
  listarSemestres(): SemestreLecturaCatalogo[];
  crearORecuperarParalelo(input: CrearParaleloRepoInput): ParaleloLectura;
  verificarTitularidadParalelo(docenteId: string, paraleloId: string): boolean;
  listarElementos(docenteId: string, paraleloId: string): ElementoLectura[];
  crearORecuperarElemento(
    docenteId: string,
    paraleloId: string,
    nombreLimpio: string,
    nombreNorm: string,
    maxElementos: number,
  ): ElementoLectura;
  eliminarElemento(
    docenteId: string,
    paraleloId: string,
    elementoId: string,
  ): void;
  listarNomina(docenteId: string, paraleloId: string): InscripcionLectura[];
  aplicarImportacionNomina(
    docenteId: string,
    paraleloId: string,
    filasValidas: readonly FilaNominaValidada[],
    erroresPrevios: readonly ErrorFilaNominaItem[],
  ): ResultadoImportacionDomain;
}

export interface INominaFileParser {
  parse(input: ArchivoNominaEntrada): Promise<readonly FilaNominaCruda[]>;
}
