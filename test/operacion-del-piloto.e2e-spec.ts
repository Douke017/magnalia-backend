import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { createHmac, randomUUID } from 'node:crypto';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import Database from 'better-sqlite3';
import { SESSION_COOKIE_NAME } from '../src/common/constants/app.constants.js';
import { SEED_EMAILS, SEED_IDS } from '../src/database/seed.js';

const BACKEND_DIR = resolve(process.cwd());
const DIST_MAIN = join(BACKEND_DIR, 'dist', 'main.js');
const DIST_MIGRATE = join(BACKEND_DIR, 'dist', 'database', 'migrate.cli.js');
const DIST_SEED = join(BACKEND_DIR, 'dist', 'database', 'seed.cli.js');

function runNodeCli(
  scriptAbsPath: string,
  envOverrides: Record<string, string | undefined>,
  cwd: string = BACKEND_DIR,
): string {
  const cleanEnv: Record<string, string> = {};
  for (const [k, v] of Object.entries({ ...process.env, ...envOverrides })) {
    if (v !== undefined) {
      cleanEnv[k] = v;
    }
  }
  return execFileSync(process.execPath, [scriptAbsPath], {
    cwd,
    env: cleanEnv,
    encoding: 'utf8',
  });
}

async function waitForPort(port: number, timeoutMs = 10000): Promise<void> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/api/docs-json`);
      if (res.status === 200) {
        return;
      }
    } catch {
      // esperar arranque
    }
    await new Promise((resolveWait) => setTimeout(resolveWait, 150));
  }
  throw new Error(
    `El servidor en puerto ${port} no respondio en ${timeoutMs}ms.`,
  );
}

function spawnCompiledBackend(
  envOverrides: Record<string, string | undefined>,
  cwd: string,
): {
  child: ChildProcess;
  logs: string[];
} {
  const logs: string[] = [];
  const cleanEnv: Record<string, string> = {};
  for (const [k, v] of Object.entries(envOverrides)) {
    if (v !== undefined) {
      cleanEnv[k] = v;
    }
  }
  const child = spawn(process.execPath, [DIST_MAIN], {
    cwd,
    env: cleanEnv,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout?.on('data', (chunk: Buffer) => logs.push(chunk.toString('utf8')));
  child.stderr?.on('data', (chunk: Buffer) => logs.push(chunk.toString('utf8')));
  return { child, logs };
}

async function stopChild(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null) {
    return;
  }
  child.kill('SIGTERM');
  await new Promise<void>((resolveStop) => {
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      resolveStop();
    }, 3000);
    child.once('exit', () => {
      clearTimeout(timer);
      resolveStop();
    });
  });
}

function createDirectTestSession(
  databasePath: string,
  docenteId: string,
  sessionSecret: string,
): string {
  const rawToken = `test-session-${randomUUID()}`;
  const tokenHash = createHmac('sha256', sessionSecret)
    .update(rawToken)
    .digest('hex');
  const now = new Date();
  const expires = new Date(now.getTime() + 60 * 60 * 1000);

  const db = new Database(databasePath);
  try {
    db.prepare(
      `INSERT INTO sesion (id, token_hash, docente_id, creada_en, expira_en, revocada_en)
       VALUES (?, ?, ?, ?, ?, NULL)`,
    ).run(
      randomUUID(),
      tokenHash,
      docenteId,
      now.toISOString(),
      expires.toISOString(),
    );
  } finally {
    db.close();
  }
  return `${SESSION_COOKIE_NAME}=${rawToken}`;
}

describe('Operacion del piloto · Artefacto compilado solo con Google OIDC (e2e)', () => {
  let tempDir: string;

  beforeAll(() => {
    if (!existsSync(DIST_MAIN)) {
      execFileSync(
        process.platform === 'win32' ? 'npm.cmd' : 'npm',
        ['run', 'build'],
        { cwd: BACKEND_DIR, stdio: 'inherit' },
      );
    }
  });

  beforeEach(() => {
    tempDir = mkdtempSync(join(tmpdir(), 'ucb-operacion-'));
  });

  afterEach(() => {
    rmSync(tempDir, { recursive: true, force: true });
  });

  it('Escenarios operativos 1 y 2: artefacto solo Google sin selector mock, segundo arranque en misma base y cambio de base y puerto sin recompilar', async () => {
    const db1Path = join(tempDir, 'primera.sqlite');
    runNodeCli(DIST_MIGRATE, { DATABASE_PATH: db1Path }, tempDir);
    runNodeCli(DIST_SEED, { DATABASE_PATH: db1Path }, tempDir);

    const sessionSecret = 'secreto-operativo-ficticio';
    const baseEnv = {
      PATH: process.env['PATH'],
      SYSTEMROOT: process.env['SYSTEMROOT'],
      NODE_ENV: 'development',
      PORT: '3311',
      DATABASE_PATH: db1Path,
      ALLOWED_EMAIL_DOMAIN: 'ucb.edu.bo',
      SESSION_SECRET: sessionSecret,
      GOOGLE_CLIENT_ID:
        '000000000000-operacion-ficticio.apps.googleusercontent.com',
      GOOGLE_CLIENT_SECRET: 'GOCSPX-operacion-ficticio',
      GOOGLE_REDIRECT_URI: 'http://127.0.0.1:3311/api/auth/google/callback',
      SESSION_COOKIE_SECURE: 'false',
      SWAGGER_ENABLED: 'true',
      S3_ENDPOINT: 'http://127.0.0.1:9000',
      S3_BUCKET: 'magnalia-privado',
      S3_ACCESS_KEY_ID: 'minio-operacion-ficticio',
      S3_SECRET_ACCESS_KEY: 'minio-operacion-ficticio',
    };

    const cookieAna = createDirectTestSession(
      db1Path,
      SEED_IDS.personas.docenteUno,
      sessionSecret,
    );
    const cookieCarlos = createDirectTestSession(
      db1Path,
      SEED_IDS.personas.docenteDos,
      sessionSecret,
    );

    let srv = spawnCompiledBackend(baseEnv, tempDir);
    try {
      await waitForPort(3311);

      const googleStart = await fetch('http://127.0.0.1:3311/api/auth/google', {
        redirect: 'manual',
      });
      expect(googleStart.status).toBe(302);
      expect(googleStart.headers.get('location')).toContain(
        'https://accounts.google.com',
      );

      const mockSelector = await fetch(
        'http://127.0.0.1:3311/mock-idp/authorize',
      );
      expect(mockSelector.status).toBe(404);

      const list1 = (await (
        await fetch('http://127.0.0.1:3311/api/paralelos', {
          headers: { Cookie: cookieAna },
        })
      ).json()) as Array<{ materia: { codigo: string } }>;
      expect(list1).toHaveLength(3);
    } finally {
      await stopChild(srv.child);
    }

    srv = spawnCompiledBackend(baseEnv, tempDir);
    try {
      await waitForPort(3311);
      const list2 = (await (
        await fetch('http://127.0.0.1:3311/api/paralelos', {
          headers: { Cookie: cookieCarlos },
        })
      ).json()) as Array<{ designacion: string }>;
      expect(list2).toHaveLength(1);
      expect(list2[0]?.designacion).toBe('Paralelo 3');
    } finally {
      await stopChild(srv.child);
    }

    const db2Path = join(tempDir, 'segunda.sqlite');
    runNodeCli(DIST_MIGRATE, { DATABASE_PATH: db2Path }, tempDir);
    const db2 = new Database(db2Path);
    try {
      db2
        .prepare(
          `INSERT INTO persona (id, correo_universitario, nombre_completo, ci, perfil_acceso, google_sub, creado_en)
           VALUES (?, ?, ?, NULL, 'DOCENTE', NULL, ?)`,
        )
        .run(
          SEED_IDS.personas.docenteUno,
          'ana.martinez@ucb.edu.bo',
          'Ana Martínez',
          '2026-08-01T08:00:00.000Z',
        );
      db2
        .prepare(
          'INSERT INTO materia (id, codigo, nombre, codigo_norm) VALUES (?, ?, ?, ?)',
        )
        .run(
          '77777777-7777-4777-8777-777777777771',
          'IND-201',
          'Investigación Operativa',
          'IND-201',
        );
      db2
        .prepare('INSERT INTO semestre (id, periodo) VALUES (?, ?)')
        .run('88888888-8888-4888-8888-888888888881', '2-2026');
      db2
        .prepare(
          `INSERT INTO paralelo (id, materia_id, semestre_id, docente_id, designacion, designacion_norm)
           VALUES (?, ?, ?, ?, ?, ?)`,
        )
        .run(
          'cccc1111-1111-4111-8111-111111111111',
          '77777777-7777-4777-8777-777777777771',
          '88888888-8888-4888-8888-888888888881',
          SEED_IDS.personas.docenteUno,
          'Paralelo U',
          'paralelo u',
        );
    } finally {
      db2.close();
    }

    const cookieDb2 = createDirectTestSession(
      db2Path,
      SEED_IDS.personas.docenteUno,
      sessionSecret,
    );

    const srv2 = spawnCompiledBackend(
      {
        ...baseEnv,
        PORT: '3312',
        DATABASE_PATH: db2Path,
        GOOGLE_REDIRECT_URI: 'http://127.0.0.1:3312/api/auth/google/callback',
      },
      tempDir,
    );
    try {
      await waitForPort(3312);
      const listDb2 = (await (
        await fetch('http://127.0.0.1:3312/api/paralelos', {
          headers: { Cookie: cookieDb2 },
        })
      ).json()) as Array<{
        designacion: string;
        materia: { codigo: string };
        semestre: { periodo: string };
      }>;
      expect(listDb2).toHaveLength(1);
      expect(listDb2[0]?.materia.codigo).toBe('IND-201');
      expect(listDb2[0]?.designacion).toBe('Paralelo U');
      expect(listDb2[0]?.semestre.periodo).toBe('2-2026');
    } finally {
      await stopChild(srv2.child);
    }
  }, 25000);

  it('migrate, seed y API resuelven la misma base desde .env con comentario en linea', async () => {
    const sessionSecret = 'secreto-dotenv-compartido';
    writeFileSync(
      join(tempDir, '.env'),
      [
        'NODE_ENV=development',
        'PORT=3314',
        'DATABASE_PATH=./oferta.sqlite # piloto',
        'ALLOWED_EMAIL_DOMAIN=ucb.edu.bo',
        `SESSION_SECRET=${sessionSecret}`,
        'GOOGLE_CLIENT_ID=0000-dotenv.apps.googleusercontent.com',
        'GOOGLE_CLIENT_SECRET=GOCSPX-dotenv',
        'GOOGLE_REDIRECT_URI=http://127.0.0.1:3314/api/auth/google/callback',
        'SESSION_COOKIE_SECURE=false',
        'SWAGGER_ENABLED=true',
        'S3_ENDPOINT=http://127.0.0.1:9000',
        'S3_BUCKET=magnalia-privado',
        'S3_ACCESS_KEY_ID=minio-dotenv',
        'S3_SECRET_ACCESS_KEY=minio-dotenv',
      ].join('\n'),
      'utf8',
    );

    runNodeCli(DIST_MIGRATE, { DATABASE_PATH: undefined }, tempDir);
    runNodeCli(DIST_SEED, { DATABASE_PATH: undefined }, tempDir);

    const expectedDbPath = join(tempDir, 'oferta.sqlite');
    expect(existsSync(expectedDbPath)).toBe(true);

    const cookieAna = createDirectTestSession(
      expectedDbPath,
      SEED_IDS.personas.docenteUno,
      sessionSecret,
    );

    const srv = spawnCompiledBackend(
      {
        PATH: process.env['PATH'],
        SYSTEMROOT: process.env['SYSTEMROOT'],
      },
      tempDir,
    );
    try {
      await waitForPort(3314);
      const list = (await (
        await fetch('http://127.0.0.1:3314/api/paralelos', {
          headers: { Cookie: cookieAna },
        })
      ).json()) as Array<{ id: string }>;
      expect(list).toHaveLength(3);
    } finally {
      await stopChild(srv.child);
    }
  }, 15000);

  it('migrate, seed y API rechazan por igual DATABASE_PATH con solo espacios en el entorno aunque .env tenga una ruta valida', async () => {
    writeFileSync(
      join(tempDir, '.env'),
      [
        'NODE_ENV=development',
        'PORT=3315',
        'DATABASE_PATH=./oferta-piloto.sqlite',
        'ALLOWED_EMAIL_DOMAIN=ucb.edu.bo',
        'SESSION_SECRET=secreto-ficticio',
        'GOOGLE_CLIENT_ID=0000-ficticio.apps.googleusercontent.com',
        'GOOGLE_CLIENT_SECRET=GOCSPX-ficticio',
        'GOOGLE_REDIRECT_URI=http://127.0.0.1:3315/api/auth/google/callback',
        'SESSION_COOKIE_SECURE=false',
        'S3_ENDPOINT=http://127.0.0.1:9000',
        'S3_BUCKET=magnalia-privado',
        'S3_ACCESS_KEY_ID=minio-ficticio',
        'S3_SECRET_ACCESS_KEY=minio-ficticio',
      ].join('\n'),
      'utf8',
    );

    const runExpectBlankFailure = async (scriptPath: string): Promise<string> => {
      const chunks: string[] = [];
      const child = spawn(process.execPath, [scriptPath], {
        cwd: tempDir,
        env: {
          PATH: process.env['PATH'],
          SYSTEMROOT: process.env['SYSTEMROOT'],
          DATABASE_PATH: '   ',
        },
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      child.stdout?.on('data', (c: Buffer) => chunks.push(c.toString('utf8')));
      child.stderr?.on('data', (c: Buffer) => chunks.push(c.toString('utf8')));

      let timedOut = false;
      const code = await new Promise<number | null>((resolveExit) => {
        const timer = setTimeout(() => {
          timedOut = true;
          child.kill('SIGKILL');
        }, 6000);
        child.once('exit', (exitCode) => {
          clearTimeout(timer);
          resolveExit(exitCode);
        });
      });

      await stopChild(child);
      expect(timedOut).toBe(false);
      expect(code).toBe(1);
      return chunks.join('\n');
    };

    const migrateOut = await runExpectBlankFailure(DIST_MIGRATE);
    const seedOut = await runExpectBlankFailure(DIST_SEED);
    const apiOut = await runExpectBlankFailure(DIST_MAIN);

    const expectedDiagnostic =
      'DATABASE_PATH no puede estar vacio o contener solo espacios.';
    expect(migrateOut).toContain(expectedDiagnostic);
    expect(seedOut).toContain(expectedDiagnostic);
    expect(apiOut).toContain(expectedDiagnostic);
    expect(existsSync(join(tempDir, 'oferta-piloto.sqlite'))).toBe(false);
  }, 15000);

  it('P2 regresion CLI: un conflicto de carga de persona termina con exit 1, identifica entidad/fila/motivo y excluye ambos correos marcadores de stdout y stderr', async () => {
    const dbPath = join(tempDir, 'seed-conflict-pii.sqlite');
    runNodeCli(DIST_MIGRATE, { DATABASE_PATH: dbPath }, tempDir);
    runNodeCli(DIST_SEED, { DATABASE_PATH: dbPath }, tempDir);

    const storedMarkerEmail = 'marcador.almacenado.901@ucb.edu.bo';
    const incomingMarkerEmail = SEED_EMAILS.docenteUno;

    const db = new Database(dbPath);
    try {
      db.prepare(
        'UPDATE persona SET correo_universitario = ? WHERE id = ?',
      ).run(storedMarkerEmail, SEED_IDS.personas.docenteUno);
    } finally {
      db.close();
    }

    const stdoutChunks: string[] = [];
    const stderrChunks: string[] = [];
    const child = spawn(process.execPath, [DIST_SEED], {
      cwd: tempDir,
      env: {
        PATH: process.env['PATH'],
        SYSTEMROOT: process.env['SYSTEMROOT'],
        DATABASE_PATH: dbPath,
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    child.stdout?.on('data', (c: Buffer) => stdoutChunks.push(c.toString('utf8')));
    child.stderr?.on('data', (c: Buffer) => stderrChunks.push(c.toString('utf8')));

    let timedOut = false;
    const exitCode = await new Promise<number | null>((resolveExit) => {
      const timer = setTimeout(() => {
        timedOut = true;
        child.kill('SIGKILL');
      }, 6000);
      child.once('exit', (code) => {
        clearTimeout(timer);
        resolveExit(code);
      });
    });

    await stopChild(child);

    const stdoutText = stdoutChunks.join('\n');
    const stderrText = stderrChunks.join('\n');
    const combinedOutput = `${stdoutText}\n${stderrText}`;

    expect(timedOut).toBe(false);
    expect(exitCode).toBe(1);
    expect(stderrText).toContain('"entidad":"persona"');
    expect(stderrText).toContain('"fila":1');
    expect(stderrText).toContain('"motivo":"id_existente_con_datos_distintos"');
    expect(combinedOutput).not.toContain(storedMarkerEmail);
    expect(combinedOutput).not.toContain(incomingMarkerEmail);

    // Comprobar que el rollback conservo intacta la fila existente
    const dbCheck = new Database(dbPath);
    try {
      const row = dbCheck
        .prepare('SELECT correo_universitario FROM persona WHERE id = ?')
        .get(SEED_IDS.personas.docenteUno) as { correo_universitario: string };
      expect(row.correo_universitario).toBe(storedMarkerEmail);
    } finally {
      dbCheck.close();
    }
  });

  it('P3 regresion CLI: si DATABASE_PATH apunta a un directorio existente emite un unico diagnostico JSON sanitizado sin rutas locales y termina con codigo 1', async () => {
    const stdoutChunks: string[] = [];
    const stderrChunks: string[] = [];
    const child = spawn(process.execPath, [DIST_SEED], {
      cwd: tempDir,
      env: {
        PATH: process.env['PATH'],
        SYSTEMROOT: process.env['SYSTEMROOT'],
        DATABASE_PATH: tempDir,
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    child.stdout?.on('data', (c: Buffer) => stdoutChunks.push(c.toString('utf8')));
    child.stderr?.on('data', (c: Buffer) => stderrChunks.push(c.toString('utf8')));

    let timedOut = false;
    const exitCode = await new Promise<number | null>((resolveExit) => {
      const timer = setTimeout(() => {
        timedOut = true;
        child.kill('SIGKILL');
      }, 6000);
      child.once('exit', (code) => {
        clearTimeout(timer);
        resolveExit(code);
      });
    });

    await stopChild(child);

    const stdoutText = stdoutChunks.join('').trim();
    const stderrText = stderrChunks.join('').trim();

    expect(timedOut).toBe(false);
    expect(exitCode).toBe(1);
    expect(stdoutText).toBe('');

    const lines = stderrText.split(/\r?\n/).filter(Boolean);
    expect(lines).toHaveLength(1);
    const parsed = JSON.parse(lines[0]!) as Record<string, unknown>;
    expect(parsed).toEqual({
      operacion: 'db:seed',
      evento: 'base_no_disponible',
      motivo: 'database_open_failed',
    });
    expect(stderrText).not.toContain(tempDir);
    expect(stderrText).not.toContain('SqliteError');
  });

  it('Escenario operativo 3: falla al arrancar sin credencial obligatoria de Google desde un directorio sin .env y oculta secretos', async () => {
    const dbPath = join(tempDir, 'google-fail.sqlite');
    const { child, logs } = spawnCompiledBackend(
      {
        PATH: process.env['PATH'],
        SYSTEMROOT: process.env['SYSTEMROOT'],
        NODE_ENV: 'production',
        PORT: '3313',
        DATABASE_PATH: dbPath,
        ALLOWED_EMAIL_DOMAIN: 'ucb.edu.bo',
        SESSION_SECRET: 'SECRETO_GOOGLE_PROHIBIDO_111',
        GOOGLE_CLIENT_ID: 'CLIENT_ID_PROHIBIDO_222',
        GOOGLE_REDIRECT_URI:
          'https://piloto.ucb.edu.bo/api/auth/google/callback',
      },
      tempDir,
    );

    let timedOut = false;
    const exitCode = await new Promise<number | null>((resolveExit) => {
      const timer = setTimeout(() => {
        timedOut = true;
        child.kill('SIGKILL');
      }, 6000);
      child.once('exit', (code) => {
        clearTimeout(timer);
        resolveExit(code);
      });
    });

    try {
      expect(timedOut).toBe(false);
      expect(exitCode).toBe(1);
      const output = logs.join('\n');
      expect(output).toContain('GOOGLE_CLIENT_SECRET');
      expect(output).not.toContain('SECRETO_GOOGLE_PROHIBIDO_111');
      expect(output).not.toContain('CLIENT_ID_PROHIBIDO_222');
    } finally {
      await stopChild(child);
    }
  });
});
