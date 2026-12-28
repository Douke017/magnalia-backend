import type { ProcessingIssueCode } from './constants/app.constants.js';

export class InactiveTermError extends Error {
  constructor() {
    super(
      'El paralelo no pertenece al semestre vigente. Revisa el semestre antes de continuar.',
    );
  }
}

export class ModelProviderError extends Error {
  constructor(cause?: unknown) {
    super('El servicio del modelo no pudo completar la solicitud.', { cause });
  }
}

export function processingFailure(error: unknown): {
  codigo: ProcessingIssueCode;
  mensaje: string;
} {
  if (error instanceof InactiveTermError) {
    return { codigo: 'SEMESTRE_NO_VIGENTE', mensaje: error.message };
  }
  if (error instanceof ModelProviderError) {
    return { codigo: 'PROVEEDOR_NO_DISPONIBLE', mensaje: error.message };
  }
  return {
    codigo: 'ERROR_INTERNO',
    mensaje:
      'El sistema no pudo completar el procesamiento. Revisa el estado del trabajo antes de reintentar.',
  };
}
