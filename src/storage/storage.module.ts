import { Global, Module } from '@nestjs/common';
import { APP_CONFIG_KEY, type AppConfig } from '../config/app.config.js';
import { ArtifactCache } from './artifact-cache.js';
import {
  OBJECT_STORAGE_PORT,
  type ObjectStoragePort,
} from './object-storage.port.js';
import { S3ObjectStorageAdapter } from './s3-object-storage.adapter.js';

@Global()
@Module({
  providers: [
    {
      provide: OBJECT_STORAGE_PORT,
      inject: [APP_CONFIG_KEY],
      useFactory: (config: AppConfig): ObjectStoragePort =>
        new S3ObjectStorageAdapter({
          endpoint: config.s3Endpoint,
          bucket: config.s3Bucket,
          region: config.s3Region,
          accessKeyId: config.s3AccessKeyId,
          secretAccessKey: config.s3SecretAccessKey,
          forcePathStyle: config.s3ForcePathStyle,
          putTimeoutMs: config.s3PutTimeoutMs,
        }),
    },
    {
      provide: ArtifactCache,
      inject: [OBJECT_STORAGE_PORT],
      useFactory: (storage: ObjectStoragePort): ArtifactCache =>
        new ArtifactCache(storage),
    },
  ],
  exports: [OBJECT_STORAGE_PORT, ArtifactCache],
})
export class StorageModule {}
