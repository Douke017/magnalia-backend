import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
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
      violations.push(`Forbidden Swagger import: ${spec}`);
    }
    if (rules.forbidExpress && (spec === 'express' || spec.startsWith('express/'))) {
      violations.push(`Forbidden Express import: ${spec}`);
    }
    if (rules.forbidHttpExceptions && spec === '@nestjs/common') {
      for (const name of dep.importedNames) {
        if (HTTP_EXCEPTION_NAMES.has(name)) {
          violations.push(`Forbidden HTTP exception from @nestjs/common: ${name}`);
        }
      }
    }
    if (
      rules.forbidSafeLogger &&
      (spec.includes('safe-logger') || dep.importedNames.includes('SafeLogger'))
    ) {
      violations.push(`Forbidden SafeLogger import: ${spec}`);
    }
    if (rules.forbidPresentation && /(^|\/)presentation(\/|$)/.test(spec)) {
      violations.push(`Forbidden presentation dependency: ${spec}`);
    }
    if (rules.forbidInfrastructure && /(^|\/)infrastructure(\/|$)/.test(spec)) {
      violations.push(`Forbidden infrastructure dependency: ${spec}`);
    }
  }

  return violations;
}

function findDomainViolations(domainRoot: string, file: string, dependencies: readonly ExtractedDependency[]): string[] {
  const sharedModules = new Set([
    resolve(SRC_ROOT, 'common/constants/app.constants.js'),
    resolve(SRC_ROOT, 'common/validation/exercise-identity.js'),
    resolve(SRC_ROOT, 'common/validation/math-delimiters.js'),
    resolve(SRC_ROOT, 'common/validation/read-result.js'),
    resolve(SRC_ROOT, 'common/validation/score-precision.js'),
  ]);
  return dependencies.flatMap(({ specifier, importedNames }) => {
    const target = resolve(dirname(file), specifier);
    const relativeToDomain = relative(domainRoot, target);
    const isLocal = relativeToDomain !== '..' && !relativeToDomain.startsWith('..' + sep) &&
      !isAbsolute(relativeToDomain);
    return specifier.startsWith('.') && !importedNames.includes('SafeLogger') &&
      (isLocal || sharedModules.has(target)) ? [] : [file + ': forbidden domain dependency ' + specifier];
  });
}

describe('Backend module boundaries checked with the TypeScript AST', () => {
  const modules = join(SRC_ROOT, 'modules');
  const domains = readdirSync(modules).filter((name) => existsSync(join(modules, name, 'domain')));
  it('keeps verification independent of the worker, persistence and the local trial', () => {
    expect(domains).toContain('verification-harness');
    const root = join(modules, 'verification-harness');
    for (const file of collectTsFiles(root)) {
      // The local CLI consumes the application. Only the CLI may depend on storage.
      if (file.startsWith(join(root, 'evaluation') + sep)) continue;
      const deps = extractDependenciesFromSource(file, readFileSync(file, 'utf8'));
      for (const { specifier } of deps) {
        expect(specifier).not.toMatch(/(^|\/)(booklets|storage|database|evaluation|skills)(\/|$)/);
      }
      if (file.startsWith(join(root, 'application') + sep)) {
        expect(findForbiddenDependencies(deps, {
          forbidSwagger: true, forbidExpress: true, forbidHttpExceptions: true,
          forbidPresentation: true, forbidInfrastructure: true,
        })).toEqual([]);
      }
    }
  });
  it.each(domains)('%s/domain imports only its domain and pure shared modules', (module) => {
    const root = resolve(SRC_ROOT, 'modules', module, 'domain');
    const files = collectTsFiles(root);
    expect(files.length).toBeGreaterThan(0);
    const violations = files.flatMap((file) => findDomainViolations(
      root, file, extractDependenciesFromSource(file, readFileSync(file, 'utf8')),
    ));
    expect(violations).toEqual([]);
  });

  it('sections/application does not import or re-export Swagger, HTTP exceptions, presentation, or infrastructure', () => {
    const files = collectTsFiles(
      join(SRC_ROOT, 'modules', 'sections', 'application'),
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

  it('sections/infrastructure does not import or re-export Swagger or presentation', () => {
    const files = collectTsFiles(
      join(SRC_ROOT, 'modules', 'sections', 'infrastructure'),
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

  it('auth/application does not import or re-export Swagger, Express, HTTP exceptions, SafeLogger, presentation, or infrastructure', () => {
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

  it('auth/infrastructure does not import or re-export presentation', () => {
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

  it('exams/application does not import or re-export Swagger, Express, HTTP exceptions, presentation, or infrastructure', () => {
    const files = collectTsFiles(
      join(SRC_ROOT, 'modules', 'exams', 'application'),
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

  it('exams/infrastructure does not import or re-export Swagger or presentation', () => {
    const files = collectTsFiles(
      join(SRC_ROOT, 'modules', 'exams', 'infrastructure'),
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

  it('booklets/application does not import or re-export Swagger, Express, HTTP exceptions, presentation, or infrastructure', () => {
    const files = collectTsFiles(
      join(SRC_ROOT, 'modules', 'booklets', 'application'),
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

  it('booklets/infrastructure does not import or re-export Swagger or presentation', () => {
    const files = collectTsFiles(
      join(SRC_ROOT, 'modules', 'booklets', 'infrastructure'),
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

  it('detects single- and double-quoted type re-exports and ignores comments', () => {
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
      `// This layer does not use express or @nestjs/swagger\nexport const OK = true;`,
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
      'export type LocalTeacher = import("./types/auth.types.js").AuthenticatedTeacher;',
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

  it('keeps test providers and environment selectors out of deployable source', () => {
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
      expect(content).not.toMatch(/better-sqlite3/i);
      expect(content).not.toMatch(/DATABASE_PATH/);
    }
  });
});
