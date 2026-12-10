import { createHash } from 'node:crypto';
import {
  ReportCompilationError,
  type GenerateReportPdfInput,
  type GenerateReportPdfOutput,
  type ReportPdfGeneratorPort,
} from '../../src/modules/reports/application/ports/report-pdf-generator.port.js';

export class ControlledReportCompiler implements ReportPdfGeneratorPort {
  readonly calls: GenerateReportPdfInput[] = [];
  failNext = false;

  async generate(
    input: GenerateReportPdfInput,
  ): Promise<GenerateReportPdfOutput> {
    this.calls.push(input);
    if (this.failNext) {
      this.failNext = false;
      throw new ReportCompilationError();
    }
    const pdfBytes = Buffer.from('%PDF-1.7\nInforme de prueba\n%%EOF\n');
    return {
      pdfBytes,
      sha256: createHash('sha256').update(pdfBytes).digest('hex'),
      sizeBytes: pdfBytes.length,
    };
  }
}
