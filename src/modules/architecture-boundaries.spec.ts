import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';

const SRC_ROOT = resolve(process.cwd(), 'src');

function collectTsFiles(dirPath: string): string[] {
  const results: string[] = [];
  for (const entry of readdirSync(dirPath)) {
    const fullPath = join(dirPath, entry);
    const stat = statSync(fullPath);
    if (stat.isDirectory()) {
      results.push(...collectTsFiles(fullPath));
    } else if (fullPath.endsWith('.ts') && !fullPath.endsWith('.spec.ts')) {
      results.push(fullPath);
    }
  }
  return results;
}

describe('Fronteras arquitectonicas de los modulos backend', () => {
  it('paralelos/application no importa Swagger, excepciones HTTP, presentacion ni infraestructura', () => {
    const files = collectTsFiles(
      join(SRC_ROOT, 'modules', 'paralelos', 'application'),
    );
    expect(files.length).toBeGreaterThanOrEqual(3);

    for (const file of files) {
      const content = readFileSync(file, 'utf8');
      expect(content).not.toMatch(/@nestjs\/swagger/);
      expect(content).not.toMatch(/NotFoundException|BadRequestException|UnauthorizedException|ForbiddenException/);
      expect(content).not.toMatch(/presentation\//);
      expect(content).not.toMatch(/infrastructure\//);
    }
  });

  it('paralelos/infrastructure no importa Swagger ni presentacion', () => {
    const files = collectTsFiles(
      join(SRC_ROOT, 'modules', 'paralelos', 'infrastructure'),
    );
    expect(files.length).toBeGreaterThanOrEqual(1);

    for (const file of files) {
      const content = readFileSync(file, 'utf8');
      expect(content).not.toMatch(/@nestjs\/swagger/);
      expect(content).not.toMatch(/presentation\//);
    }
  });

  it('auth/application no importa Swagger, Express, excepciones HTTP, presentacion ni infraestructura', () => {
    const files = collectTsFiles(
      join(SRC_ROOT, 'modules', 'auth', 'application'),
    );
    expect(files.length).toBeGreaterThanOrEqual(4);

    for (const file of files) {
      const content = readFileSync(file, 'utf8');
      expect(content).not.toMatch(/@nestjs\/swagger/);
      expect(content).not.toMatch(/from 'express'/);
      expect(content).not.toMatch(/NotFoundException|BadRequestException|UnauthorizedException|ForbiddenException/);
      expect(content).not.toMatch(/presentation\//);
      expect(content).not.toMatch(/infrastructure\//);
    }
  });

  it('auth/infrastructure no importa presentacion', () => {
    const files = collectTsFiles(
      join(SRC_ROOT, 'modules', 'auth', 'infrastructure'),
    );
    expect(files.length).toBeGreaterThanOrEqual(2);

    for (const file of files) {
      const content = readFileSync(file, 'utf8');
      expect(content).not.toMatch(/presentation\//);
    }
  });

  it('src/ desplegable no contiene proveedores simulados ni selector mock-idp', () => {
    const allSrcFiles = collectTsFiles(SRC_ROOT);
    expect(allSrcFiles.length).toBeGreaterThan(10);

    for (const file of allSrcFiles) {
      const content = readFileSync(file, 'utf8');
      expect(content).not.toMatch(/mock-idp/i);
      expect(content).not.toMatch(/MockIdentityProvider/);
      expect(content).not.toMatch(/AUTH_PROVIDER/);
    }
  });
});
