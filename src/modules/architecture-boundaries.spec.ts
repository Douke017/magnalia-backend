import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import ts from 'typescript';

const SRC_ROOT = resolve(process.cwd(), 'src');

interface ExtractedDependency {
  readonly specifier: string;
  readonly importedNames: readonly string[];
}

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

function extractDependenciesFromSource(
  fileName: string,
  sourceText: string,
): ExtractedDependency[] {
  const sourceFile = ts.createSourceFile(
    fileName,
    sourceText,
    ts.ScriptTarget.ESNext,
    true,
    ts.ScriptKind.TS,
  );
  const dependencies: ExtractedDependency[] = [];

  function visit(node: ts.Node): void {
    if (
      ts.isImportDeclaration(node) &&
      ts.isStringLiteral(node.moduleSpecifier)
    ) {
      const names: string[] = [];
      const clause = node.importClause;
      if (clause?.name) {
        names.push(clause.name.text);
      }
      if (clause?.namedBindings) {
        if (ts.isNamedImports(clause.namedBindings)) {
          for (const el of clause.namedBindings.elements) {
            names.push(el.propertyName?.text ?? el.name.text);
          }
        } else if (ts.isNamespaceImport(clause.namedBindings)) {
          names.push(clause.namedBindings.name.text);
        }
      }
      dependencies.push({
        specifier: node.moduleSpecifier.text,
        importedNames: names,
      });
    } else if (
      ts.isExportDeclaration(node) &&
      node.moduleSpecifier &&
      ts.isStringLiteral(node.moduleSpecifier)
    ) {
      const names: string[] = [];
      if (node.exportClause && ts.isNamedExports(node.exportClause)) {
        for (const el of node.exportClause.elements) {
          names.push(el.propertyName?.text ?? el.name.text);
        }
      }
      dependencies.push({
        specifier: node.moduleSpecifier.text,
        importedNames: names,
      });
    } else if (
      ts.isImportEqualsDeclaration(node) &&
      ts.isExternalModuleReference(node.moduleReference) &&
      ts.isStringLiteral(node.moduleReference.expression)
    ) {
      dependencies.push({
        specifier: node.moduleReference.expression.text,
        importedNames: [node.name.text],
      });
    } else if (
      ts.isCallExpression(node) &&
      node.expression.kind === ts.SyntaxKind.ImportKeyword &&
      node.arguments.length > 0 &&
      ts.isStringLiteral(node.arguments[0]!)
    ) {
      dependencies.push({
        specifier: node.arguments[0]!.text,
        importedNames: [],
      });
    } else if (
      ts.isImportTypeNode(node) &&
      ts.isLiteralTypeNode(node.argument) &&
      ts.isStringLiteral(node.argument.literal)
    ) {
      const names: string[] = [];
      if (node.qualifier && ts.isIdentifier(node.qualifier)) {
        names.push(node.qualifier.text);
      }
      dependencies.push({
        specifier: node.argument.literal.text,
        importedNames: names,
      });
    }

    ts.forEachChild(node, visit);
  }

  visit(sourceFile);
  return dependencies;
}

const HTTP_EXCEPTION_NAMES = new Set([
  'HttpException',
  'NotFoundException',
  'BadRequestException',
  'UnauthorizedException',
  'ForbiddenException',
  'ServiceUnavailableException',
]);

function findForbiddenDependencies(
  dependencies: readonly ExtractedDependency[],
  rules: {
    readonly forbidSwagger?: boolean;
    readonly forbidExpress?: boolean;
    readonly forbidHttpExceptions?: boolean;
    readonly forbidSafeLogger?: boolean;
    readonly forbidPresentation?: boolean;
    readonly forbidInfrastructure?: boolean;
  },
): string[] {
  const violations: string[] = [];

  for (const dep of dependencies) {
    const spec = dep.specifier;

    if (rules.forbidSwagger && (spec === '@nestjs/swagger' || spec.startsWith('@nestjs/swagger/'))) {
      violations.push(`importacion prohibida de Swagger: ${spec}`);
    }
    if (rules.forbidExpress && (spec === 'express' || spec.startsWith('express/'))) {
      violations.push(`importacion prohibida de Express: ${spec}`);
    }
    if (rules.forbidHttpExceptions && spec === '@nestjs/common') {
      for (const name of dep.importedNames) {
        if (HTTP_EXCEPTION_NAMES.has(name)) {
          violations.push(`excepcion HTTP prohibida desde @nestjs/common: ${name}`);
        }
      }
    }
    if (
      rules.forbidSafeLogger &&
      (spec.includes('safe-logger') || dep.importedNames.includes('SafeLogger'))
    ) {
      violations.push(`importacion prohibida de SafeLogger: ${spec}`);
    }
    if (rules.forbidPresentation && /(^|\/)presentation(\/|$)/.test(spec)) {
      violations.push(`dependencia prohibida hacia presentation/: ${spec}`);
    }
    if (rules.forbidInfrastructure && /(^|\/)infrastructure(\/|$)/.test(spec)) {
      violations.push(`dependencia prohibida hacia infrastructure/: ${spec}`);
    }
  }

  return violations;
}

describe('Fronteras arquitectonicas de los modulos backend (AST TypeScript)', () => {
  it('paralelos/application no importa ni reexporta Swagger, excepciones HTTP, presentacion ni infraestructura', () => {
    const files = collectTsFiles(
      join(SRC_ROOT, 'modules', 'paralelos', 'application'),
    );
    expect(files.length).toBeGreaterThan(0);

    for (const file of files) {
      const deps = extractDependenciesFromSource(
        file,
        readFileSync(file, 'utf8'),
      );
      const violations = findForbiddenDependencies(deps, {
        forbidSwagger: true,
        forbidHttpExceptions: true,
        forbidPresentation: true,
        forbidInfrastructure: true,
      });
      expect(violations, file).toEqual([]);
    }
  });

  it('paralelos/infrastructure no importa ni reexporta Swagger ni presentacion', () => {
    const files = collectTsFiles(
      join(SRC_ROOT, 'modules', 'paralelos', 'infrastructure'),
    );
    expect(files.length).toBeGreaterThan(0);

    for (const file of files) {
      const deps = extractDependenciesFromSource(
        file,
        readFileSync(file, 'utf8'),
      );
      const violations = findForbiddenDependencies(deps, {
        forbidSwagger: true,
        forbidPresentation: true,
      });
      expect(violations, file).toEqual([]);
    }
  });

  it('auth/application no importa ni reexporta Swagger, Express, excepciones HTTP, SafeLogger, presentacion ni infraestructura', () => {
    const files = collectTsFiles(
      join(SRC_ROOT, 'modules', 'auth', 'application'),
    );
    expect(files.length).toBeGreaterThan(0);

    for (const file of files) {
      const deps = extractDependenciesFromSource(
        file,
        readFileSync(file, 'utf8'),
      );
      const violations = findForbiddenDependencies(deps, {
        forbidSwagger: true,
        forbidExpress: true,
        forbidHttpExceptions: true,
        forbidSafeLogger: true,
        forbidPresentation: true,
        forbidInfrastructure: true,
      });
      expect(violations, file).toEqual([]);
    }
  });

  it('auth/infrastructure no importa ni reexporta presentacion', () => {
    const files = collectTsFiles(
      join(SRC_ROOT, 'modules', 'auth', 'infrastructure'),
    );
    expect(files.length).toBeGreaterThan(0);

    for (const file of files) {
      const deps = extractDependenciesFromSource(
        file,
        readFileSync(file, 'utf8'),
      );
      const violations = findForbiddenDependencies(deps, {
        forbidPresentation: true,
      });
      expect(violations, file).toEqual([]);
    }
  });

  it('examenes/application no importa ni reexporta Swagger, Express, excepciones HTTP, presentacion ni infraestructura', () => {
    const files = collectTsFiles(
      join(SRC_ROOT, 'modules', 'examenes', 'application'),
    );
    expect(files.length).toBeGreaterThan(0);

    for (const file of files) {
      const deps = extractDependenciesFromSource(
        file,
        readFileSync(file, 'utf8'),
      );
      const violations = findForbiddenDependencies(deps, {
        forbidSwagger: true,
        forbidExpress: true,
        forbidHttpExceptions: true,
        forbidPresentation: true,
        forbidInfrastructure: true,
      });
      expect(violations, file).toEqual([]);
    }
  });

  it('examenes/infrastructure no importa ni reexporta Swagger ni presentacion', () => {
    const files = collectTsFiles(
      join(SRC_ROOT, 'modules', 'examenes', 'infrastructure'),
    );
    expect(files.length).toBeGreaterThan(0);

    for (const file of files) {
      const deps = extractDependenciesFromSource(
        file,
        readFileSync(file, 'utf8'),
      );
      const violations = findForbiddenDependencies(deps, {
        forbidSwagger: true,
        forbidPresentation: true,
      });
      expect(violations, file).toEqual([]);
    }
  });

  it('cuadernillos/application no importa ni reexporta Swagger, Express, excepciones HTTP, presentacion ni infraestructura', () => {
    const files = collectTsFiles(
      join(SRC_ROOT, 'modules', 'cuadernillos', 'application'),
    );
    expect(files.length).toBeGreaterThan(0);

    for (const file of files) {
      const deps = extractDependenciesFromSource(
        file,
        readFileSync(file, 'utf8'),
      );
      const violations = findForbiddenDependencies(deps, {
        forbidSwagger: true,
        forbidExpress: true,
        forbidHttpExceptions: true,
        forbidPresentation: true,
        forbidInfrastructure: true,
      });
      expect(violations, file).toEqual([]);
    }
  });

  it('cuadernillos/infrastructure no importa ni reexporta Swagger ni presentacion', () => {
    const files = collectTsFiles(
      join(SRC_ROOT, 'modules', 'cuadernillos', 'infrastructure'),
    );
    expect(files.length).toBeGreaterThan(0);

    for (const file of files) {
      const deps = extractDependenciesFromSource(
        file,
        readFileSync(file, 'utf8'),
      );
      const violations = findForbiddenDependencies(deps, {
        forbidSwagger: true,
        forbidPresentation: true,
      });
      expect(violations, file).toEqual([]);
    }
  });

  it('el analizador AST detecta reexportaciones de tipo con comillas dobles o simples e ignora comentarios', () => {
    const doubleQuoteReexport = extractDependenciesFromSource(
      'sample.ts',
      'export type { Request } from "express";',
    );
    expect(
      findForbiddenDependencies(doubleQuoteReexport, { forbidExpress: true }),
    ).toHaveLength(1);

    const singleQuoteTypeImport = extractDependenciesFromSource(
      'sample.ts',
      "import type { Response } from 'express';",
    );
    expect(
      findForbiddenDependencies(singleQuoteTypeImport, { forbidExpress: true }),
    ).toHaveLength(1);

    const commentMentioningExpress = extractDependenciesFromSource(
      'sample.ts',
      `// Nota: esta capa no usa express ni @nestjs/swagger\nexport const OK = true;`,
    );
    expect(
      findForbiddenDependencies(commentMentioningExpress, {
        forbidExpress: true,
        forbidSwagger: true,
      }),
    ).toEqual([]);

    const importTypeExpress = extractDependenciesFromSource(
      'sample.ts',
      'export type HttpRequest = import("express").Request;',
    );
    expect(
      findForbiddenDependencies(importTypeExpress, { forbidExpress: true }),
    ).toHaveLength(1);

    const importTypeAllowed = extractDependenciesFromSource(
      'sample.ts',
      'export type LocalDocente = import("./types/auth.types.js").AuthenticatedDocente;',
    );
    expect(
      findForbiddenDependencies(importTypeAllowed, {
        forbidExpress: true,
        forbidSwagger: true,
        forbidPresentation: true,
        forbidInfrastructure: true,
      }),
    ).toEqual([]);
  });

  it('src/ desplegable no contiene proveedores simulados ni selectores de entorno de prueba', () => {
    const allSrcFiles = collectTsFiles(SRC_ROOT);
    expect(allSrcFiles.length).toBeGreaterThan(0);

    for (const file of allSrcFiles) {
      const content = readFileSync(file, 'utf8');
      expect(content).not.toMatch(/mock-idp/i);
      expect(content).not.toMatch(/MockIdentityProvider/);
      expect(content).not.toMatch(/AUTH_PROVIDER/);
      expect(content).not.toMatch(/STORAGE_DRIVER/);
      expect(content).not.toMatch(/STORAGE_LOCAL_DIR/);
      expect(content).not.toMatch(/LocalFsObjectStorageAdapter/);
    }
  });
});
