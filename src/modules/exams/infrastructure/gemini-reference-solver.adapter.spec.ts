import { ApiError } from '@google/genai';
import { SafeLogger } from '../../../common/logging/safe-logger.js';
import { validateAppEnv } from '../../../config/app.config.js';
import {
  ReferenceProviderUnavailableError,
  InvalidReferenceResultError,
} from '../application/ports/reference-solver.port.js';
import { GeminiReferenceSolverAdapter } from './gemini-reference-solver.adapter.js';

describe('GeminiReferenceSolverAdapter', () => {
  const baseEnv = {
    NODE_ENV: 'test',
    PORT: '3000',
    DATABASE_URL: 'postgresql://magnalia:magnalia-local@127.0.0.1:5432/magnalia',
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

  it('logs only technical metadata from a Gemini failure', async () => {
    const apiKey = 'secreto-sintetico-para-la-prueba';
    const adapter = new GeminiReferenceSolverAdapter(validateAppEnv({
      ...baseEnv,
      GEMINI_API_KEY: apiKey,
      REFERENCE_SOLVER_MODEL: 'gemini-4-hydrogen',
    }));
    const failure = new ApiError({ status: 429, message: apiKey });
    failure.name = 'Nombre con datos privados';
    (adapter as unknown as { client: unknown }).client = {
      interactions: { create: vi.fn().mockRejectedValue(failure) },
    };

    const log = vi.spyOn(SafeLogger, 'warn').mockImplementation(() => {});
    try {
      await expect(adapter.solveStatement({
        bytes: Buffer.from('enunciado sintético'),
        mimeType: 'application/pdf',
        maximumScore: 100,
      })).rejects.toBeInstanceOf(ReferenceProviderUnavailableError);
      expect(log.mock.calls).toEqual([[{
        operation: 'worker.reference',
        event: 'reference_provider_unavailable',
        errorName: 'ApiError',
        statusCode: 429,
        modelName: 'gemini-4-hydrogen',
      }]]);
    } finally {
      log.mockRestore();
    }
  });

  it('reports a controlled provider error when GEMINI_API_KEY is missing', async () => {
    const config = validateAppEnv(baseEnv);
    const adapter = new GeminiReferenceSolverAdapter(config);

    await expect(
      adapter.solveStatement({
        bytes: Buffer.from('%PDF-1.7\ntest'),
        mimeType: 'application/pdf',
        maximumScore: 100,
      }),
    ).rejects.toBeInstanceOf(ReferenceProviderUnavailableError);
  });

  it('validates complete and incomplete output and rejects invalid JSON with store disabled', async () => {
    const config = validateAppEnv({
      ...baseEnv,
      GEMINI_API_KEY: 'clave-ficticia-unit-test',
      REFERENCE_SOLVER_MODEL: 'gemini-4-hydrogen',
    });
    const adapter = new GeminiReferenceSolverAdapter(config);

    const calls: unknown[] = [];
    const responses = [
      {
        output_text: JSON.stringify({
          estado: 'COMPLETA',
          ejercicios: [
            {
              ejercicio: 'Problema 1',
              enunciado: 'Derivar f(x) = x^2',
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

    const okResult = await adapter.solveStatement({
      bytes: Buffer.from('%PDF-1.7\n'),
      mimeType: 'application/pdf',
      maximumScore: 100,
    });
    expect(okResult).toEqual({
      status: 'COMPLETA',
      model: 'gemini-4-hydrogen',
      exercises: [
        {
          ejercicio: 'Problema 1',
              enunciado: 'Derivar f(x) = x^2',
          pasos: [{ numero: 1, latex: "f'(x) = 2x" }],
        },
      ],
    });
    expect(calls[0]).toMatchObject({
      model: 'gemini-4-hydrogen',
      store: false,
    });

    const incomplete = await adapter.solveStatement({
      bytes: Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      mimeType: 'image/png',
      maximumScore: null,
    });
    expect(incomplete).toEqual({
      status: 'INCOMPLETA',
      model: 'gemini-4-hydrogen',
      message: 'Pagina borrosa sin enunciado legible.',
    });

    await expect(
      adapter.solveStatement({
        bytes: Buffer.from([0xff, 0xd8, 0xff, 0xe0]),
        mimeType: 'image/jpeg',
        maximumScore: null,
      }),
    ).rejects.toBeInstanceOf(InvalidReferenceResultError);
  });
});
