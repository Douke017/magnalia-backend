import { ApiError } from '@google/genai';
import { SafeLogger } from '../../../common/logging/safe-logger.js';
import { validateAppEnv } from '../../../config/app.config.js';
import {
  ReferenciaProveedorTemporalError,
  ReferenciaResultadoInvalidoError,
} from '../application/ports/referencia-solver.port.js';
import { GeminiReferenciaSolverAdapter } from './gemini-referencia-solver.adapter.js';

describe('GeminiReferenciaSolverAdapter', () => {
  const baseEnv = {
    NODE_ENV: 'test',
    PORT: '3000',
    DATABASE_PATH: ':memory:',
    ALLOWED_EMAIL_DOMAIN: 'ucb.edu.bo',
    SESSION_SECRET: 'secret-test',
    GOOGLE_CLIENT_ID: '0000-test.apps.googleusercontent.com',
    GOOGLE_CLIENT_SECRET: 'GOCSPX-test',
    GOOGLE_REDIRECT_URI: 'http://localhost:3000/api/auth/google/callback',
    S3_ENDPOINT: 'http://localhost:9000',
    S3_BUCKET: 'magnalia-privado',
    S3_ACCESS_KEY_ID: 'minio-test',
    S3_SECRET_ACCESS_KEY: 'minio-test',
  };

  it('registra solo metadatos técnicos del fallo de Gemini', async () => {
    const apiKey = 'secreto-sintetico-para-la-prueba';
    const adapter = new GeminiReferenciaSolverAdapter(validateAppEnv({
      ...baseEnv,
      GEMINI_API_KEY: apiKey,
      REFERENCE_SOLVER_MODEL: 'gemini-4-hydrogen',
    }));
    const fallo = new ApiError({ status: 429, message: apiKey });
    fallo.name = 'Nombre con datos privados';
    (adapter as unknown as { client: unknown }).client = {
      interactions: { create: vi.fn().mockRejectedValue(fallo) },
    };

    const log = vi.spyOn(SafeLogger, 'warn').mockImplementation(() => {});
    try {
      await expect(adapter.resolverEnunciado({
        bytes: Buffer.from('enunciado sintético'),
        mimeType: 'application/pdf',
        puntajeMaximo: 100,
      })).rejects.toBeInstanceOf(ReferenciaProveedorTemporalError);
      expect(log.mock.calls).toEqual([[{
        operacion: 'worker.referencia',
        evento: 'proveedor_referencia_no_disponible',
        errorName: 'ApiError',
        statusCode: 429,
        modelName: 'gemini-4-hydrogen',
      }]]);
    } finally {
      log.mockRestore();
    }
  });

  it('falla de forma controlada con ReferenciaProveedorTemporalError si no hay GEMINI_API_KEY configurada', async () => {
    const config = validateAppEnv(baseEnv);
    const adapter = new GeminiReferenciaSolverAdapter(config);

    await expect(
      adapter.resolverEnunciado({
        bytes: Buffer.from('%PDF-1.7\ntest'),
        mimeType: 'application/pdf',
        puntajeMaximo: 100,
      }),
    ).rejects.toBeInstanceOf(ReferenciaProveedorTemporalError);
  });

  it('valida salida COMPLETA, INCOMPLETA y rechaza JSON invalido usando interactions.create con store: false', async () => {
    const config = validateAppEnv({
      ...baseEnv,
      GEMINI_API_KEY: 'clave-ficticia-unit-test',
      REFERENCE_SOLVER_MODEL: 'gemini-4-hydrogen',
    });
    const adapter = new GeminiReferenciaSolverAdapter(config);

    const calls: unknown[] = [];
    const responses = [
      {
        output_text: JSON.stringify({
          estado: 'COMPLETA',
          ejercicios: [
            {
              ejercicio: 'Problema 1',
              pasos: [{ numero: 1, latex: 'f\'(x) = 2x' }],
            },
          ],
        }),
      },
      {
        output_text: JSON.stringify({
          estado: 'INCOMPLETA',
          motivoIncompleta: 'Pagina borrosa sin enunciado legible.',
        }),
      },
      {
        output_text: '{json-corrupto',
      },
    ];

    (adapter as unknown as { client: unknown }).client = {
      interactions: {
        create: async (payload: unknown) => {
          calls.push(payload);
          return responses.shift();
        },
      },
    };

    const okResult = await adapter.resolverEnunciado({
      bytes: Buffer.from('%PDF-1.7\n'),
      mimeType: 'application/pdf',
      puntajeMaximo: 100,
    });
    expect(okResult).toEqual({
      estado: 'COMPLETA',
      modelo: 'gemini-4-hydrogen',
      ejercicios: [
        {
          ejercicio: 'Problema 1',
          pasos: [{ numero: 1, latex: "f'(x) = 2x" }],
        },
      ],
    });
    expect(calls[0]).toMatchObject({
      model: 'gemini-4-hydrogen',
      store: false,
    });

    const incomplete = await adapter.resolverEnunciado({
      bytes: Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      mimeType: 'image/png',
      puntajeMaximo: null,
    });
    expect(incomplete).toEqual({
      estado: 'INCOMPLETA',
      modelo: 'gemini-4-hydrogen',
      mensaje: 'Pagina borrosa sin enunciado legible.',
    });

    await expect(
      adapter.resolverEnunciado({
        bytes: Buffer.from([0xff, 0xd8, 0xff, 0xe0]),
        mimeType: 'image/jpeg',
        puntajeMaximo: null,
      }),
    ).rejects.toBeInstanceOf(ReferenciaResultadoInvalidoError);
  });
});
