import { createReadStream } from 'node:fs';
import { addAbortSignal, Readable } from 'node:stream';
import {
  DeleteObjectCommand,
  GetObjectCommand,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import type { OnApplicationShutdown } from '@nestjs/common';
import { DEFAULT_CONFIG_VALUES } from '../common/constants/app.constants.js';
import { S3_READ_TIMEOUT_MS, withProviderDeadline } from '../common/async/provider-deadline.js';
import {
  ObjectNotFoundError,
  type ObjectStoragePort,
  ObjectStorageUnavailableError,
  type PutObjectBytesInput,
  type PutObjectInput,
  type StoredObjectStream,
} from './object-storage.port.js';

export interface S3StorageOptions {
  readonly endpoint: string;
  readonly bucket: string;
  readonly region: string;
  readonly accessKeyId: string;
  readonly secretAccessKey: string;
  readonly forcePathStyle: boolean;
  readonly putTimeoutMs?: number;
}

function isS3NotFoundError(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) {
    return false;
  }
  const name =
    'name' in error && typeof error.name === 'string' ? error.name : '';
  const code =
    'Code' in error && typeof error.Code === 'string' ? error.Code : '';
  const status =
    '$metadata' in error &&
    typeof error.$metadata === 'object' &&
    error.$metadata !== null &&
    'httpStatusCode' in error.$metadata
      ? (error.$metadata as { httpStatusCode?: unknown }).httpStatusCode
      : undefined;

  return name === 'NoSuchKey' || code === 'NoSuchKey' || status === 404;
}

export class S3ObjectStorageAdapter
  implements ObjectStoragePort, OnApplicationShutdown
{
  private readonly client: S3Client;
  private readonly bucket: string;
  private readonly putTimeoutMs: number;

  constructor(options: S3StorageOptions, clientOverride?: S3Client) {
    this.bucket = options.bucket;
    this.putTimeoutMs =
      options.putTimeoutMs ?? DEFAULT_CONFIG_VALUES.S3_PUT_TIMEOUT_MS;
    this.client =
      clientOverride ??
      new S3Client({
        endpoint: options.endpoint,
        region: options.region,
        forcePathStyle: options.forcePathStyle,
        requestChecksumCalculation: 'WHEN_REQUIRED',
        responseChecksumValidation: 'WHEN_REQUIRED',
        credentials: {
          accessKeyId: options.accessKeyId,
          secretAccessKey: options.secretAccessKey,
        },
      });
  }

  onApplicationShutdown(): void {
    this.client.destroy();
  }

  async putObjectFromFile(input: PutObjectInput): Promise<void> {
    const effectiveTimeoutMs =
      input.timeoutMs !== undefined
        ? Math.min(this.putTimeoutMs, input.timeoutMs)
        : this.putTimeoutMs;
    if (!Number.isFinite(effectiveTimeoutMs) || effectiveTimeoutMs <= 0) {
      throw new ObjectStorageUnavailableError(
        'Se agoto el plazo de transferencia hacia S3/MinIO.',
      );
    }

    const fileStream = createReadStream(input.filePath);
    const abortSignal = AbortSignal.timeout(effectiveTimeoutMs);
    const onAbort = (): void => {
      if (!fileStream.destroyed) {
        fileStream.destroy();
      }
    };
    abortSignal.addEventListener('abort', onAbort, { once: true });
    try {
      await this.client.send(
        new PutObjectCommand({
          Bucket: this.bucket,
          Key: input.key,
          Body: fileStream,
          ContentType: input.contentType,
          ContentLength: input.contentLength,
        }),
        { abortSignal },
      );
    } catch {
      throw new ObjectStorageUnavailableError(
        'No fue posible almacenar el objeto privado en S3/MinIO.',
      );
    } finally {
      abortSignal.removeEventListener('abort', onAbort);
      if (!fileStream.destroyed) {
        fileStream.destroy();
      }
    }
  }

  async putObjectBytes(input: PutObjectBytesInput): Promise<void> {
    const effectiveTimeoutMs =
      input.timeoutMs !== undefined
        ? Math.min(this.putTimeoutMs, input.timeoutMs)
        : this.putTimeoutMs;
    if (!Number.isFinite(effectiveTimeoutMs) || effectiveTimeoutMs <= 0) {
      throw new ObjectStorageUnavailableError(
        'Se agoto el plazo de transferencia hacia Cloudflare R2/S3.',
      );
    }

    try {
      await this.client.send(
        new PutObjectCommand({
          Bucket: this.bucket,
          Key: input.key,
          Body: input.bytes,
          ContentType: input.contentType,
          ContentLength: input.bytes.byteLength,
        }),
        { abortSignal: AbortSignal.timeout(effectiveTimeoutMs) },
      );
    } catch {
      throw new ObjectStorageUnavailableError(
        'No fue posible almacenar el artefacto privado en Cloudflare R2/S3.',
      );
    }
  }

  async getObjectStream(key: string): Promise<StoredObjectStream> {
    try {
      const bodySignal = AbortSignal.timeout(S3_READ_TIMEOUT_MS);
      return await withProviderDeadline(S3_READ_TIMEOUT_MS, async (signal) => {
        const response = await this.client.send(
          new GetObjectCommand({ Bucket: this.bucket, Key: key }), { abortSignal: signal },
        );
        if (!response.Body) throw new ObjectNotFoundError();
        if (response.Body instanceof Readable) {
          return {
            stream: addAbortSignal(bodySignal, response.Body),
            contentLength: response.ContentLength,
          };
        }
        const bytes = await response.Body.transformToByteArray();
        return {
          stream: Readable.from(Buffer.from(bytes)),
          contentLength: bytes.byteLength,
        };
      });
    } catch (error) {
      if (error instanceof ObjectNotFoundError || isS3NotFoundError(error)) {
        throw new ObjectNotFoundError();
      }
      throw new ObjectStorageUnavailableError(
        'No fue posible recuperar el objeto privado desde S3/MinIO.',
      );
    }
  }

  async getObjectBytes(key: string): Promise<Buffer> {
    try {
      return await withProviderDeadline(S3_READ_TIMEOUT_MS, async (abortSignal) => {
        const response = await this.client.send(
          new GetObjectCommand({ Bucket: this.bucket, Key: key }), { abortSignal },
        );
        if (!response.Body) throw new ObjectNotFoundError();
        if (response.Body instanceof Readable) addAbortSignal(abortSignal, response.Body);
        return Buffer.from(await response.Body.transformToByteArray());
      });
    } catch (error) {
      if (error instanceof ObjectNotFoundError || isS3NotFoundError(error)) {
        throw new ObjectNotFoundError();
      }
      throw new ObjectStorageUnavailableError(
        'No fue posible leer los bytes del objeto privado desde S3/MinIO.',
      );
    }
  }

  async deleteObject(key: string): Promise<void> {
    try {
      await this.client.send(
        new DeleteObjectCommand({
          Bucket: this.bucket,
          Key: key,
        }),
        { abortSignal: AbortSignal.timeout(this.putTimeoutMs) },
      );
    } catch (error) {
      if (isS3NotFoundError(error)) {
        return;
      }
      throw new ObjectStorageUnavailableError(
        'No fue posible eliminar el objeto privado en S3/MinIO.',
      );
    }
  }
}
