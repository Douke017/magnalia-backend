export interface SafeLogPayload {
  operacion: string;
  evento: string;
  statusCode?: number;
  motivo?: string;
  puerto?: number;
  proveedor?: string;
  errorName?: string;
  modelName?: string;
  code?: string;
  exitCode?: number;
}

export class SafeLogger {
  static info(payload: SafeLogPayload): void {
    const entry = SafeLogger.buildEntry('info', payload);
    process.stdout.write(`${JSON.stringify(entry)}\n`);
  }

  static warn(payload: SafeLogPayload): void {
    const entry = SafeLogger.buildEntry('warn', payload);
    process.stderr.write(`${JSON.stringify(entry)}\n`);
  }

  static error(payload: SafeLogPayload): void {
    const entry = SafeLogger.buildEntry('error', payload);
    process.stderr.write(`${JSON.stringify(entry)}\n`);
  }

  private static buildEntry(
    nivel: 'info' | 'warn' | 'error',
    payload: SafeLogPayload,
  ): Record<string, string | number> {
    const entry: Record<string, string | number> = {
      timestamp: new Date().toISOString(),
      nivel,
      operacion: payload.operacion,
      evento: payload.evento,
    };

    if (payload.statusCode !== undefined) {
      entry['statusCode'] = payload.statusCode;
    }
    if (payload.motivo !== undefined) {
      entry['motivo'] = payload.motivo;
    }
    if (payload.puerto !== undefined) {
      entry['puerto'] = payload.puerto;
    }
    if (payload.proveedor !== undefined) {
      entry['proveedor'] = payload.proveedor;
    }

    for (const field of ['errorName', 'modelName', 'code', 'exitCode'] as const) {
      const value = payload[field];
      if (value !== undefined) entry[field] = value;
    }

    return entry;
  }
}
