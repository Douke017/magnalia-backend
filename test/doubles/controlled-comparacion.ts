import { ComparadorAritmetico } from '../../src/modules/cuadernillos/application/comparador-aritmetico.js';
import type {
  ComparadorCuadernillo,
  EntradaComparacion,
  ResultadoComparacion,
} from '../../src/modules/cuadernillos/application/ports/cuadernillo-pipeline.port.js';

export class ControlledComparacion implements ComparadorCuadernillo {
  readonly llamadas: EntradaComparacion[] = [];
  private readonly aritmetico = new ComparadorAritmetico();
  puntajePropuesto: number | null = null;

  async comparar(entrada: EntradaComparacion): Promise<ResultadoComparacion> {
    this.llamadas.push(entrada);
    return {
      ...(await this.aritmetico.comparar(entrada)),
      puntajeEstimado: this.puntajePropuesto,
    };
  }
}
