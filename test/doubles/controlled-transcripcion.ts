import type {
  PasoPagina,
  TranscripcionPagina,
  TranscriptorCuadernillo,
} from '../../src/modules/cuadernillos/application/ports/cuadernillo-pipeline.port.js';

export class ControlledTranscripcion implements TranscriptorCuadernillo {
  readonly llamadas: Parameters<TranscriptorCuadernillo['transcribir']>[0][] =
    [];
  readonly paginas = new Map<number, readonly PasoPagina[]>();
  antesDeResponder?: (marca: number) => Promise<void>;

  async transcribir(
    input: Parameters<TranscriptorCuadernillo['transcribir']>[0],
  ): Promise<TranscripcionPagina> {
    this.llamadas.push(input);
    const marca = input.bytes.at(-1)!;
    await this.antesDeResponder?.(marca);
    return {
      modelo: 'vision-controlada-v1',
      pasos: this.paginas.get(marca) ?? [],
    };
  }
}
