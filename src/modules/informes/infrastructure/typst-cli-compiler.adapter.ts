import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFile, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import {
  CompilacionInformeError,
  type GenerarInformePdfInput,
  type GenerarInformePdfOutput,
  type InformePdfGeneratorPort,
} from '../application/ports/informe-pdf-generator.port.js';
import { latexToTypst } from './latex-to-typst.js';

const run = promisify(execFile);
const plantilla = new URL('./informe.typ', import.meta.url);

export class TypstCliCompilerAdapter implements InformePdfGeneratorPort {
  constructor(
    private readonly executable = 'typst',
    private readonly timeoutMs = 30_000,
    private readonly tempRoot = tmpdir(),
  ) {}

  async generar(
    input: GenerarInformePdfInput,
  ): Promise<GenerarInformePdfOutput> {
    try {
      const root = await mkdtemp(join(this.tempRoot, 'magnalia-typst-'));
      try {
        const main = join(root, 'informe.typ');
        const target = join(root, 'informe.pdf');
        const data = {
          ...input,
          referencia: input.referencia.map(({ ejercicio, pasos }) => ({
            ejercicio,
            pasos: pasos.map(({ numero, latex }) => ({
              numero,
              formula: latexToTypst(latex),
            })),
          })),
          transcripcion: input.transcripcion.map(({ latex, ...paso }) => ({
            ...paso,
            formula: latex === null ? null : latexToTypst(latex),
          })),
        };

        await copyFile(plantilla, main);
        await writeFile(join(root, 'datos.json'), JSON.stringify(data), {
          mode: 0o600,
        });
        await run(
          this.executable,
          ['compile', '--root', root, '--ignore-system-fonts', main, target],
          {
            cwd: root,
            timeout: this.timeoutMs,
            maxBuffer: 256 * 1024,
            windowsHide: true,
          },
        );

        const pdfBytes = await readFile(target);
        if (
          pdfBytes.subarray(0, 5).toString('ascii') !== '%PDF-' ||
          !pdfBytes.subarray(-32).toString('ascii').trimEnd().endsWith('%%EOF')
        ) {
          throw new CompilacionInformeError();
        }

        return {
          pdfBytes,
          sha256: createHash('sha256').update(pdfBytes).digest('hex'),
          tamanoBytes: pdfBytes.length,
        };
      } finally {
        await rm(root, { recursive: true, force: true, maxRetries: 3 });
      }
    } catch {
      // Los argumentos y stderr de Typst pueden contener rutas o datos académicos.
      throw new CompilacionInformeError();
    }
  }
}
