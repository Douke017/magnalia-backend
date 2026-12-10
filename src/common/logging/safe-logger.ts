export interface SafeLogPayload {
  operation: string;
  event: string;
  statusCode?: number;
  reason?: string;
  port?: number;
  provider?: string;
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
    level: 'info' | 'warn' | 'error',
    payload: SafeLogPayload,
  ): Record<string, string | number> {
    const entry: Record<string, string | number> = {
      timestamp: new Date().toISOString(),
      level,
      operation: payload.operation,
      event: payload.event,
    };

    if (payload.statusCode !== undefined) {
      entry['statusCode'] = payload.statusCode;
    }
    if (payload.reason !== undefined) {
      entry['reason'] = payload.reason;
    }
    if (payload.port !== undefined) {
      entry['port'] = payload.port;
    }
    if (payload.provider !== undefined) {
      entry['provider'] = payload.provider;
    }

    for (const field of ['errorName', 'modelName', 'code', 'exitCode'] as const) {
      const value = payload[field];
      if (value !== undefined) entry[field] = value;
    }

    return entry;
  }
}
