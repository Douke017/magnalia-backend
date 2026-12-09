import { createHash } from 'node:crypto';
import {
  CompilacionInformeError,
  type GenerarInformePdfInput,
  type GenerarInformePdfOutput,
  type InformePdfGeneratorPort,
} from '../../src/modules/informes/application/ports/informe-pdf-generator.port.js';

export class ControlledInformeCompiler implements InformePdfGeneratorPort {
  readonly llamadas: GenerarInformePdfInput[] = [];
  failNext = false;

  async generar(
    input: GenerarInformePdfInput,
  ): Promise<GenerarInformePdfOutput> {
    this.llamadas.push(input);
    if (this.failNext) {
      this.failNext = false;
      throw new CompilacionInformeError();
    }
    const pdfBytes = Buffer.from('%PDF-1.7\nInforme de prueba\n%%EOF\n');
    return {
      pdfBytes,
      sha256: createHash('sha256').update(pdfBytes).digest('hex'),
      tamanoBytes: pdfBytes.length,
    };
  }
}
