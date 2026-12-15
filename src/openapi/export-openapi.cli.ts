import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { NestFactory } from '@nestjs/core';
import { AppModule } from '../app.module.js';
import { configureApplication } from '../bootstrap.js';
import {
  createOpenApiDocument,
  OPENAPI_CONTRACT_VERSION,
  serializeOpenApiDocument,
} from './openapi-document.js';

const DEFAULT_CONTRACT_PATH = resolve(process.cwd(), 'contracts/openapi.json');

function ensureEphemeralContractEnv(): void {
  process.env['NODE_ENV'] = 'test';
  process.env['PORT'] = '3000';
  process.env['DATABASE_URL'] =
    'postgresql://magnalia:magnalia-local@127.0.0.1:5432/magnalia_openapi';
  process.env['ALLOWED_EMAIL_DOMAIN'] = 'ucb.edu.bo';
  process.env['SESSION_SECRET'] = 'ephemeral-openapi-export-secret';
  process.env['GOOGLE_CLIENT_ID'] =
    '000000000000-openapi-export.apps.googleusercontent.com';
  process.env['GOOGLE_CLIENT_SECRET'] = 'GOCSPX-openapi-export-placeholder';
  process.env['GOOGLE_REDIRECT_URI'] =
    'http://localhost:3000/api/auth/google/callback';
  process.env['SWAGGER_ENABLED'] = 'true';
  process.env['S3_ENDPOINT'] = 'http://localhost:9000';
  process.env['S3_BUCKET'] = 'magnalia-privado';
  process.env['S3_ACCESS_KEY_ID'] = 'openapi-export-placeholder';
  process.env['S3_SECRET_ACCESS_KEY'] = 'openapi-export-placeholder';
}

function summarizeDiff(expectedJson: string, currentJson: string): string {
  try {
    const expected = JSON.parse(expectedJson) as {
      paths?: Record<string, unknown>;
      components?: { schemas?: Record<string, unknown> };
    };
    const current = JSON.parse(currentJson) as {
      paths?: Record<string, unknown>;
      components?: { schemas?: Record<string, unknown> };
    };
    const expectedPaths = Object.keys(expected.paths ?? {}).sort();
    const currentPaths = Object.keys(current.paths ?? {}).sort();
    const expectedSchemas = Object.keys(
      expected.components?.schemas ?? {},
    ).sort();
    const currentSchemas = Object.keys(current.components?.schemas ?? {}).sort();

    return JSON.stringify({
      publishedPaths: currentPaths,
      generatedPaths: expectedPaths,
      publishedSchemas: currentSchemas,
      generatedSchemas: expectedSchemas,
    });
  } catch {
    return 'El archivo contracts/openapi.json existente no contiene JSON valido.';
  }
}

async function main(): Promise<void> {
  const isCheckMode = process.argv.includes('--check');
  ensureEphemeralContractEnv();

  const app = await NestFactory.create(AppModule, { logger: false });
  try {
    configureApplication(app);
    const document = createOpenApiDocument(app);
    const serialized = serializeOpenApiDocument(document);

    if (isCheckMode) {
      if (!existsSync(DEFAULT_CONTRACT_PATH)) {
        console.error(
          `Contrato desactualizado: no existe ${DEFAULT_CONTRACT_PATH}. Ejecute: npm run openapi:export`,
        );
        process.exitCode = 1;
        return;
      }

      const current = readFileSync(DEFAULT_CONTRACT_PATH, 'utf8').replaceAll(
        '\r\n',
        '\n',
      );
      if (current !== serialized) {
        console.error(
          `Contrato OpenAPI desactualizado respecto al codigo actual (${DEFAULT_CONTRACT_PATH}). Ejecute: npm run openapi:export`,
        );
        console.error(summarizeDiff(serialized, current));
        process.exitCode = 1;
        return;
      }

      console.log(
        JSON.stringify({
          operation: 'openapi:check',
          status: 'up_to_date',
          version: OPENAPI_CONTRACT_VERSION,
          file: 'contracts/openapi.json',
        }),
      );
      return;
    }

    mkdirSync(dirname(DEFAULT_CONTRACT_PATH), { recursive: true });
    writeFileSync(DEFAULT_CONTRACT_PATH, serialized, 'utf8');
    console.log(
      JSON.stringify({
        operation: 'openapi:export',
        version: OPENAPI_CONTRACT_VERSION,
        file: 'contracts/openapi.json',
      }),
    );
  } finally {
    await app.close();
  }
}

main().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
