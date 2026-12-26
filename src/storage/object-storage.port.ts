import type { Readable } from 'node:stream';

export const OBJECT_STORAGE_PORT = Symbol('OBJECT_STORAGE_PORT');

export interface PutObjectInput {
  readonly key: string;
  readonly filePath: string;
  readonly contentType: string;
  readonly contentLength: number;
  readonly timeoutMs?: number;
}

export interface PutObjectBytesInput {
  readonly key: string;
  readonly bytes: Buffer;
  readonly contentType: string;
  readonly timeoutMs?: number;
}

export interface StoredObjectStream {
  readonly stream: Readable;
  readonly contentLength?: number;
}

export class ObjectStorageUnavailableError extends Error {
  constructor(message = 'El almacenamiento privado no esta disponible temporalmente.') {
    super(message);
    this.name = 'ObjectStorageUnavailableError';
  }
}

export class ObjectNotFoundError extends Error {
  constructor(message = 'Objeto privado no encontrado en almacenamiento.') {
    super(message);
    this.name = 'ObjectNotFoundError';
  }
}

export interface ObjectStoragePort {
  putObjectFromFile(input: PutObjectInput): Promise<void>;
  putObjectBytes(input: PutObjectBytesInput): Promise<void>;
  getObjectStream(key: string): Promise<StoredObjectStream>;
  getObjectBytes(key: string): Promise<Buffer>;
  deleteObject(key: string): Promise<void>;
}
