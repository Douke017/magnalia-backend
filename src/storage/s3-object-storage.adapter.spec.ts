import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import {
  DeleteObjectCommand,
  GetObjectCommand,
  PutObjectCommand,
  type S3Client,
} from '@aws-sdk/client-s3';
import { vi } from 'vitest';
import {
  ObjectNotFoundError,
  ObjectStorageUnavailableError,
} from './object-storage.port.js';
import { S3ObjectStorageAdapter } from './s3-object-storage.adapter.js';

describe('S3ObjectStorageAdapter', () => {
  let tempDir: string;

  beforeEach(() => {
    tempDir = mkdtempSync(join(tmpdir(), 'magnalia-s3-adapter-test-'));
  });

  afterEach(() => {
    rmSync(tempDir, { recursive: true, force: true });
  });

  it('sends PutObject, GetObject, and DeleteObject with the bucket and key and destroys the client on shutdown', async () => {
    const payload = Buffer.from('%PDF-1.7\ns3-test');
    const send = vi.fn(async (command: unknown) => {
      if (command instanceof PutObjectCommand) {
        const body = command.input.Body as Readable;
        const chunks: Buffer[] = [];
        for await (const chunk of body) {
          chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
        }
        expect(Buffer.concat(chunks).equals(payload)).toBe(true);
        return {};
      }
      if (command instanceof GetObjectCommand) {
        return {
          Body: Object.assign(Readable.from([payload]), {
            transformToByteArray: async () => new Uint8Array(payload),
          }),
          ContentLength: payload.length,
        };
      }
      if (command instanceof DeleteObjectCommand) {
        return {};
      }
      throw new Error('Comando inesperado');
    });
    const destroy = vi.fn();

    const fakeClient = { send, destroy } as unknown as S3Client;
    const adapter = new S3ObjectStorageAdapter(
      {
        endpoint: 'http://localhost:9000',
        bucket: 'magnalia-privado',
        region: 'us-east-1',
        accessKeyId: 'minio-key',
        secretAccessKey: 'minio-secret',
        forcePathStyle: true,
      },
      fakeClient,
    );

    const srcFile = join(tempDir, 'doc.pdf');
    writeFileSync(srcFile, payload);

    await adapter.putObjectFromFile({
      key: 'enunciados/a/b/c.pdf',
      filePath: srcFile,
      contentType: 'application/pdf',
      contentLength: payload.length,
    });
    expect(send).toHaveBeenCalledWith(
      expect.any(PutObjectCommand),
      expect.objectContaining({
        abortSignal: expect.any(AbortSignal),
      }),
    );

    const bytes = await adapter.getObjectBytes('enunciados/a/b/c.pdf');
    expect(bytes.equals(payload)).toBe(true);

    const streamResult = await adapter.getObjectStream('enunciados/a/b/c.pdf');
    expect(streamResult.contentLength).toBe(payload.length);
    streamResult.stream.destroy();

    await adapter.deleteObject('enunciados/a/b/c.pdf');
    expect(send).toHaveBeenCalledWith(
      expect.any(DeleteObjectCommand),
      expect.objectContaining({
        abortSignal: expect.any(AbortSignal),
      }),
    );

    adapter.onApplicationShutdown();
    expect(destroy).toHaveBeenCalledTimes(1);
  });

  it('maps NoSuchKey to ObjectNotFoundError and network failures to ObjectStorageUnavailableError', async () => {
    const send = vi
      .fn()
      .mockRejectedValueOnce({ name: 'NoSuchKey' })
      .mockRejectedValueOnce(new Error('ECONNREFUSED'));

    const adapter = new S3ObjectStorageAdapter(
      {
        endpoint: 'http://localhost:9000',
        bucket: 'magnalia-privado',
        region: 'us-east-1',
        accessKeyId: 'minio-key',
        secretAccessKey: 'minio-secret',
        forcePathStyle: true,
      },
      { send, destroy: vi.fn() } as unknown as S3Client,
    );

    await expect(adapter.getObjectBytes('faltante.pdf')).rejects.toBeInstanceOf(
      ObjectNotFoundError,
    );
    await expect(adapter.getObjectBytes('otro.pdf')).rejects.toBeInstanceOf(
      ObjectStorageUnavailableError,
    );
  });

  it('aborts PutObjectCommand when putTimeoutMs expires and converts the error to ObjectStorageUnavailableError', async () => {
    const send = vi.fn(
      (_command: unknown, options?: { abortSignal?: AbortSignal }) =>
        new Promise((_resolve, reject) => {
          options?.abortSignal?.addEventListener(
            'abort',
            () => reject(options.abortSignal?.reason ?? new Error('Timeout')),
            { once: true },
          );
        }),
    );

    const adapter = new S3ObjectStorageAdapter(
      {
        endpoint: 'http://localhost:9000',
        bucket: 'magnalia-privado',
        region: 'us-east-1',
        accessKeyId: 'minio-key',
        secretAccessKey: 'minio-secret',
        forcePathStyle: true,
        putTimeoutMs: 25,
      },
      { send, destroy: vi.fn() } as unknown as S3Client,
    );

    const srcFile = join(tempDir, 'slow.pdf');
    writeFileSync(srcFile, Buffer.from('%PDF-1.7\nslow'));

    await expect(
      adapter.putObjectFromFile({
        key: 'enunciados/a/b/slow.pdf',
        filePath: srcFile,
        contentType: 'application/pdf',
        contentLength: 13,
      }),
    ).rejects.toBeInstanceOf(ObjectStorageUnavailableError);

    // Use the smaller batch timeout when below putTimeoutMs and reject nonpositive values immediately.
    const adapterLong = new S3ObjectStorageAdapter(
      {
        endpoint: 'http://localhost:9000',
        bucket: 'magnalia-privado',
        region: 'us-east-1',
        accessKeyId: 'minio-key',
        secretAccessKey: 'minio-secret',
        forcePathStyle: true,
        putTimeoutMs: 60_000,
      },
      { send, destroy: vi.fn() } as unknown as S3Client,
    );

    await expect(
      adapterLong.putObjectFromFile({
        key: 'cuadernillos/a/b/batch-timeout.pdf',
        filePath: srcFile,
        contentType: 'application/pdf',
        contentLength: 13,
        timeoutMs: 20,
      }),
    ).rejects.toBeInstanceOf(ObjectStorageUnavailableError);

    await expect(
      adapterLong.putObjectFromFile({
        key: 'cuadernillos/a/b/zero-timeout.pdf',
        filePath: srcFile,
        contentType: 'application/pdf',
        contentLength: 13,
        timeoutMs: 0,
      }),
    ).rejects.toBeInstanceOf(ObjectStorageUnavailableError);
  });
});
