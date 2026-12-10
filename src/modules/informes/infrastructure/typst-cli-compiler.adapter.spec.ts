import { createHash } from 'node:crypto';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SafeLogger } from '../../../common/logging/safe-logger.js';
import {
  CompilacionInformeError,
  type GenerarInformePdfInput,
} from '../application/ports/informe-pdf-generator.port.js';
import { TypstCliCompilerAdapter } from './typst-cli-compiler.adapter.js';

const entrada: GenerarInformePdfInput = {
  cuadernilloId: '340ff620-930c-4242-ae7c-f95f131331bc',
  version: 2,
  paralelo: {
    materiaCodigo: 'MAT-123',
    materiaNombre: 'Investigación Operativa',
    semestrePeriodo: '2026-2',
    designacion: 'Paralelo 1',
  },
  examen: { titulo: 'Optimización lineal', puntajeMaximo: 100 },
  estudiante: {
    nombre: 'Estudiante de prueba',
    correo: 'estudiante@ejemplo.edu',
  },
  referencia: [
    {
      ejercicio: '1',
      pasos: [
        { numero: 1, latex: String.raw`\frac{x_i^2}{\alpha} \leq 3` },
        { numero: 2, latex: String.raw`\begin{bmatrix}1&2\\3&4\end{bmatrix}` },
        { numero: 3, latex: String.raw`\left.\frac{x^3}{3}\right|_0^1` },
      ],
    },
  ],
  transcripcion: [
    {
      ejercicio: '1',
      pagina: 1,
      paso: 1,
      latex: String.raw`\text{Método alternativo}`,
      lectura: 'LEGIBLE',
    },
    { ejercicio: '1', pagina: 2, paso: 2, latex: null, lectura: 'DUDOSA' },
    {
      ejercicio: '2',
      pagina: 2,
      paso: 1,
      latex: '#read("fuera.txt")',
      lectura: 'LEGIBLE',
    },
  ],
  observaciones: [
    {
      ejercicio: '1',
      pagina: 1,
      paso: 1,
      categoria: 'PROCEDIMIENTO_POR_REVISAR',
      detalle: 'Verificar la sustitución.',
    },
  ],
  puntajeEstimado: null,
  incidencia: [],
};

describe('Compilador Typst CLI', () => {
  let tempRoot: string;
  beforeEach(async () => {
    tempRoot = await mkdtemp(join(tmpdir(), 'magnalia-typst-spec-'));
  });

  afterEach(async () => {
    await rm(tempRoot, { recursive: true, force: true });
  });

  it('propaga un error tipado y limpia los temporales si el ejecutable falta', async () => {
    const compilador = new TypstCliCompilerAdapter(
      join(tempRoot, 'typst-inexistente'),
      3_000,
      tempRoot,
    );
    const log = vi.spyOn(SafeLogger, 'warn').mockImplementation(() => {});
    try {
      await expect(compilador.generar(entrada)).rejects.toThrow(
        CompilacionInformeError,
      );
      expect(log.mock.calls).toEqual([[{
        operacion: 'worker.informe',
        evento: 'compilacion_typst_fallida',
        code: 'ENOENT',
      }]]);
      expect(await readdir(tempRoot)).toEqual([]);
    } finally {
      log.mockRestore();
    }
  });

  it('termina el proceso al vencer el timeout y limpia los temporales', async () => {
    const compilador = new TypstCliCompilerAdapter(
      process.execPath,
      1,
      tempRoot,
    );
    await expect(compilador.generar(entrada)).rejects.toThrow(
      CompilacionInformeError,
    );
    expect(await readdir(tempRoot)).toEqual([]);
  });

  const typst = process.env['TEST_TYPST_BIN'];

  it.runIf(Boolean(typst)).each([0, null])(
    'compila con Typst real y estimación %s',
    async (puntajeEstimado) => {
      const compilador = new TypstCliCompilerAdapter(typst, 30_000, tempRoot);
      const salida = await compilador.generar({
        ...entrada,
        puntajeEstimado,
        incidencia:
          puntajeEstimado === null
            ? [
                {
                  codigo: 'LECTURA_DUDOSA',
                  mensaje: 'El ejercicio requiere revisión.',
                  reintentable: false,
                },
              ]
            : [],
      });

      expect(salida.pdfBytes.subarray(0, 5).toString()).toBe('%PDF-');
      expect(salida.tamanoBytes).toBe(salida.pdfBytes.length);
      expect(salida.sha256).toBe(
        createHash('sha256').update(salida.pdfBytes).digest('hex'),
      );
      expect(await readdir(tempRoot)).toEqual([]);
    },
  );
});
