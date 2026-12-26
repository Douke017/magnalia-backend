import { createHash } from 'node:crypto';
import { Inject, Injectable, Optional } from '@nestjs/common';
import {
  OBJECT_STORAGE_PORT,
  type ObjectStoragePort,
  ObjectStorageUnavailableError,
} from './object-storage.port.js';

const DEFAULT_MAX_ENTRIES = 256;
const DEFAULT_MAX_BYTES = 16 * 1024 * 1024;

export interface PreparedTextArtifact {
  readonly bytes: Buffer;
  readonly sizeBytes: number;
  readonly sha256: string;
}

export function prepareUtf8Artifact(text: string): PreparedTextArtifact {
  const bytes = Buffer.from(text, 'utf8');
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  return {
    bytes,
    sizeBytes: bytes.byteLength,
    sha256,
  };
}

@Injectable()
export class ArtifactCache {
  private readonly entries = new Map<string, Buffer>();
  private totalBytes = 0;

  constructor(
    @Inject(OBJECT_STORAGE_PORT)
    private readonly objectStorage: ObjectStoragePort,
    @Optional()
    private readonly maxEntries: number = DEFAULT_MAX_ENTRIES,
    @Optional()
    private readonly maxBytes: number = DEFAULT_MAX_BYTES,
  ) {}

  seed(sha256: string, bytes: Buffer): void {
    const normalizedHash = sha256.toLowerCase();
    if (bytes.byteLength > this.maxBytes) {
      return;
    }
    const existing = this.entries.get(normalizedHash);
    if (existing) {
      this.totalBytes -= existing.byteLength;
      this.entries.delete(normalizedHash);
    }
    while (
      this.entries.size >= this.maxEntries ||
      this.totalBytes + bytes.byteLength > this.maxBytes
    ) {
      const oldestKey = this.entries.keys().next().value;
      if (oldestKey === undefined) {
        break;
      }
      const evicted = this.entries.get(oldestKey);
      this.entries.delete(oldestKey);
      if (evicted) {
        this.totalBytes -= evicted.byteLength;
      }
    }
    const copy = Buffer.from(bytes);
    this.entries.set(normalizedHash, copy);
    this.totalBytes += copy.byteLength;
  }

  has(sha256: string): boolean {
    return this.entries.has(sha256.toLowerCase());
  }

  async putTextArtifact(input: {
    readonly key: string;
    readonly contentType: 'application/yaml' | 'text/markdown';
    readonly text: string;
    readonly timeoutMs?: number;
  }): Promise<PreparedTextArtifact> {
    const prepared = prepareUtf8Artifact(input.text);
    await this.objectStorage.putObjectBytes({
      key: input.key,
      bytes: prepared.bytes,
      contentType: input.contentType,
      timeoutMs: input.timeoutMs,
    });
    this.seed(prepared.sha256, prepared.bytes);
    return prepared;
  }

  async getTextBySha256(
    storageKey: string,
    expectedSha256: string,
  ): Promise<string> {
    const normalizedHash = expectedSha256.toLowerCase();
    const cached = this.entries.get(normalizedHash);
    if (cached) {
      this.entries.delete(normalizedHash);
      this.entries.set(normalizedHash, cached);
      return cached.toString('utf8');
    }

    const bytes = await this.objectStorage.getObjectBytes(storageKey);
    const actualSha256 = createHash('sha256').update(bytes).digest('hex');
    if (actualSha256 !== normalizedHash) {
      throw new ObjectStorageUnavailableError(
        'La huella SHA-256 del artefacto privado no coincide con el registro.',
      );
    }
    this.seed(normalizedHash, bytes);
    return bytes.toString('utf8');
  }
}
