import { describe, expect, it } from 'vitest';
import { resolvePostgresPoolConfig } from './sql-connection.js';

describe('resolvePostgresPoolConfig TLS verification', () => {
  it('enforces rejectUnauthorized: true by default on non-local PostgreSQL hosts', () => {
    const defaultRemote = resolvePostgresPoolConfig(
      'postgresql://magnalia:secret@db.managed.cloud:5432/magnalia',
      { nodeEnv: 'production' },
    );
    expect(defaultRemote.ssl).toEqual({ rejectUnauthorized: true });

    const requireRemote = resolvePostgresPoolConfig(
      'postgresql://magnalia:secret@db.managed.cloud:5432/magnalia?sslmode=require',
      { nodeEnv: 'production' },
    );
    expect(requireRemote.ssl).toEqual({ rejectUnauthorized: true });
    expect(requireRemote.connectionString).not.toContain('sslmode=');

    const verifyFullRemote = resolvePostgresPoolConfig(
      'postgresql://magnalia:secret@db.managed.cloud:5432/magnalia?sslmode=verify-full',
      { nodeEnv: 'production' },
    );
    expect(verifyFullRemote.ssl).toEqual({ rejectUnauthorized: true });
  });

  it('disables TLS automatically on local loopback and internal postgres hosts when sslmode is unset', () => {
    for (const host of ['127.0.0.1', 'localhost', 'postgres']) {
      const resolved = resolvePostgresPoolConfig(
        `postgresql://magnalia:local@${host}:5432/magnalia`,
        { nodeEnv: 'development' },
      );
      expect(resolved.ssl).toBe(false);
    }
  });

  it('blocks sslmode=no-verify in production and allows it only in non-production environments', () => {
    expect(() =>
      resolvePostgresPoolConfig(
        'postgresql://magnalia:secret@db.staging.cloud:5432/magnalia?sslmode=no-verify',
        { nodeEnv: 'production' },
      ),
    ).toThrow(/no-verify/);

    const devNoVerify = resolvePostgresPoolConfig(
      'postgresql://magnalia:secret@db.staging.cloud:5432/magnalia?sslmode=no-verify',
      { nodeEnv: 'development' },
    );
    expect(devNoVerify.ssl).toEqual({ rejectUnauthorized: false });
  });
});
