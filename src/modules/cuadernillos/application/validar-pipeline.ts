import { CATEGORIAS_OBSERVACION } from '../../../common/constants/app.constants.js';
import {
  ResultadoCuadernilloInvalidoError,
  type ResultadoComparacion,
  type TranscripcionPagina,
} from './ports/cuadernillo-pipeline.port.js';
import type {
  IncidenciaCuadernillo,
  ObservacionFase1,
  PasoTranscrito,
} from './types/cuadernillos.types.js';

export const MENSAJE_LECTURA_DUDOSA =
  'Algunos pasos requieren revisión por lectura dudosa.';

function esTexto(value: unknown, max: number): value is string {
  return (
    typeof value === 'string' &&
    value.trim().length > 0 &&
    Array.from(value).length <= max
  );
}

function pasoDudoso(paso: PasoTranscrito): boolean {
  return paso.lectura === 'DUDOSA' || paso.latex === null;
}

export function validarPagina(resultado: {
  modelo: string;
  pasos: unknown;
}): TranscripcionPagina {
  if (!esTexto(resultado.modelo, 180) || !Array.isArray(resultado.pasos)) {
    throw new ResultadoCuadernilloInvalidoError();
  }
  const pasos = (resultado.pasos as unknown[]).map((entrada) => {
    if (entrada === null || typeof entrada !== 'object')
      throw new ResultadoCuadernilloInvalidoError();
    const { ejercicio, latex, lectura } = entrada as Record<string, unknown>;
    if (
      !esTexto(ejercicio, 80) ||
      (lectura !== 'LEGIBLE' && lectura !== 'DUDOSA') ||
      (latex !== null && !esTexto(latex, 9000)) ||
      (lectura === 'LEGIBLE' && latex === null)
    ) {
      throw new ResultadoCuadernilloInvalidoError();
    }
    return {
      ejercicio: ejercicio.trim(),
      latex: lectura === 'DUDOSA' ? null : latex!.trim(),
      lectura,
    } as const;
  });
  return { modelo: resultado.modelo.trim(), pasos };
}

export function incidenciaLecturaDudosa(
  transcripcion: readonly PasoTranscrito[],
  observaciones: readonly ObservacionFase1[],
): IncidenciaCuadernillo[] {
  return transcripcion.some(pasoDudoso) ||
    observaciones.some((o) => o.categoria === 'DUDA_DE_LECTURA')
    ? [
        {
          codigo: 'LECTURA_DUDOSA',
          mensaje: MENSAJE_LECTURA_DUDOSA,
          reintentable: false,
        },
      ]
    : [];
}

function ancla(
  paso: Pick<PasoTranscrito, 'ejercicio' | 'pagina' | 'paso'>,
): string {
  return JSON.stringify([paso.ejercicio, paso.pagina, paso.paso]);
}

export function observacionesLecturaDudosa(
  transcripcion: readonly PasoTranscrito[],
): ObservacionFase1[] {
  return transcripcion
    .filter(pasoDudoso)
    .map(({ ejercicio, pagina, paso }) => ({
      ejercicio,
      pagina,
      paso,
      categoria: 'DUDA_DE_LECTURA',
      detalle:
        'No se distingue con certeza el desarrollo de este paso en la página indicada.',
    }));
}

export function validarComparacion(
  resultado: ResultadoComparacion,
  transcripcion: readonly PasoTranscrito[],
  maximo: number | null,
): ResultadoComparacion {
  if (
    !esTexto(resultado.modelo, 180) ||
    !Array.isArray(resultado.observaciones)
  ) {
    throw new ResultadoCuadernilloInvalidoError();
  }
  const fuentes = new Map(transcripcion.map((paso) => [ancla(paso), paso]));
  const observaciones = observacionesLecturaDudosa(transcripcion);
  for (const observacion of resultado.observaciones) {
    if (!observacion) throw new ResultadoCuadernilloInvalidoError();
    const paso = fuentes.get(ancla(observacion));
    if (
      !paso ||
      !esTexto(observacion.detalle, 4000) ||
      !CATEGORIAS_OBSERVACION.includes(observacion.categoria)
    ) {
      throw new ResultadoCuadernilloInvalidoError();
    }
    if (!pasoDudoso(paso)) {
      observaciones.push({
        ejercicio: paso.ejercicio,
        pagina: paso.pagina,
        paso: paso.paso,
        categoria: observacion.categoria,
        detalle: observacion.detalle.trim(),
      });
    }
  }

  const hayDuda = observaciones.some((o) => o.categoria === 'DUDA_DE_LECTURA');
  const puntaje = maximo === null || hayDuda ? null : resultado.puntajeEstimado;
  if (
    puntaje !== null &&
    (!Number.isFinite(puntaje) || puntaje < 0 || puntaje > maximo!)
  ) {
    throw new ResultadoCuadernilloInvalidoError();
  }
  return {
    modelo: resultado.modelo.trim(),
    observaciones,
    puntajeEstimado: puntaje,
  };
}
