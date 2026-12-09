import { readFile } from 'node:fs/promises';
import { Readable } from 'node:stream';
import {
  ObjectNotFoundError,
  type ObjectStoragePort,
  ObjectStorageUnavailableError,
  type PutObjectInput,
  type StoredObjectStream,
} from '../../src/storage/object-storage.port.js';

export class InMemoryObjectStorage implements ObjectStoragePort {
  private readonly objects = new Map<string, Buffer>();
  public failNextPut = false;
  public failNextGet = false;
  public failNextDelete = false;
  public onBeforePut?: (key: string) => Promise<void> | void;
  public onAfterPut?: (key: string) => Promise<void> | void;
  public onBeforeDelete?: (key: string) => Promise<void> | void;

  async putObjectFromFile(input: PutObjectInput): Promise<void> {
    if (this.failNextPut) {
      this.failNextPut = false;
      throw new ObjectStorageUnavailableError('Fallo simulado de almacenamiento S3.');
    }
    if (this.onBeforePut) {
      const hook = this.onBeforePut;
      this.onBeforePut = undefined;
      await hook(input.key);
    }
    const bytes = await readFile(input.filePath);
    this.objects.set(input.key, bytes);
    if (this.onAfterPut) {
      const hook = this.onAfterPut;
      this.onAfterPut = undefined;
      await hook(input.key);
    }
  }

  async getObjectStream(key: string): Promise<StoredObjectStream> {
    if (this.failNextGet) {
      this.failNextGet = false;
      throw new ObjectStorageUnavailableError('Lectura S3 temporalmente indisponible.');
    }
    const bytes = this.objects.get(key);
    if (!bytes) {
      throw new ObjectNotFoundError();
    }
    return {
      stream: Readable.from(Buffer.from(bytes)),
      contentLength: bytes.byteLength,
    };
  }

  async getObjectBytes(key: string): Promise<Buffer> {
    const bytes = this.objects.get(key);
    if (!bytes) {
      throw new ObjectNotFoundError();
    }
    return Buffer.from(bytes);
  }

  async deleteObject(key: string): Promise<void> {
    if (this.onBeforeDelete) {
      await this.onBeforeDelete(key);
    }
    if (this.failNextDelete) {
      this.failNextDelete = false;
      throw new ObjectStorageUnavailableError('Borrado S3 temporalmente indisponible.');
    }
    this.objects.delete(key);
  }

  has(key: string): boolean {
    return this.objects.has(key);
  }

  size(): number {
    return this.objects.size;
  }
}
