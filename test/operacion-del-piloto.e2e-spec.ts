import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { createHmac, randomUUID } from 'node:crypto';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import Database from 'better-sqlite3';
import { SESSION_COOKIE_NAME } from '../src/common/constants/app.constants.js';
import { SEED_IDS } from '../src/database/seed.js';

const BACKEND_DIR = resolve(process.cwd());
const DIST_MAIN = join(BACKEND_DIR, 'dist', 'main.js');

function runNodeCli(
  scriptRel: string,
  envOverrides: Record<string, string>,
): string {
  return execFileSync(process.execPath, [scriptRel], {
    cwd: BACKEND_DIR,
    env: { ...process.env, ...envOverrides },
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

function spawnCompiledBackend(envOverrides: Record<string, string>): {
  child: ChildProcess;
  logs: string[];
} {
  const logs: string[] = [];
  const child = spawn(process.execPath, ['dist/main.js'], {
    cwd: BACKEND_DIR,
    env: { ...process.env, ...envOverrides },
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
    runNodeCli('dist/database/migrate.cli.js', { DATABASE_PATH: db1Path });
    runNodeCli('dist/database/seed.cli.js', { DATABASE_PATH: db1Path });

    const sessionSecret = 'secreto-operativo-ficticio';
    const baseEnv = {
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

    // Primer arranque con db1
    let srv = spawnCompiledBackend(baseEnv);
    try {
      await waitForPort(3311);

      // El artefacto desplegable redirige a Google real y carece de /mock-idp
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

    // Segundo arranque sobre la misma base db1 conserva datos y cantidades
    srv = spawnCompiledBackend(baseEnv);
    try {
      await waitForPort(3311);
      const list2 = (await (
        await fetch('http://127.0.0.1:3311/api/paralelos', {
          headers: { Cookie: cookieCarlos },
        })
      ).json()) as Array<{ designacion: string }>;
      expect(list2).toHaveLength(1);
      expect(list2[0]?.designacion).toBe('Paralelo C');
    } finally {
      await stopChild(srv.child);
    }

    // Segunda base distinguible en otro puerto con el mismo dist/main.js sin recompilar
    const db2Path = join(tempDir, 'segunda.sqlite');
    runNodeCli('dist/database/migrate.cli.js', { DATABASE_PATH: db2Path });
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
        .prepare('INSERT INTO materia (id, codigo, nombre) VALUES (?, ?, ?)')
        .run(
          '77777777-7777-4777-8777-777777777771',
          'IND-201',
          'Investigación Operativa',
        );
      db2
        .prepare('INSERT INTO semestre (id, periodo) VALUES (?, ?)')
        .run('88888888-8888-4888-8888-888888888881', '2-2026');
      db2
        .prepare(
          `INSERT INTO paralelo (id, materia_id, semestre_id, docente_id, designacion)
           VALUES (?, ?, ?, ?, ?)`,
        )
        .run(
          'cccc1111-1111-4111-8111-111111111111',
          '77777777-7777-4777-8777-777777777771',
          '88888888-8888-4888-8888-888888888881',
          SEED_IDS.personas.docenteUno,
          'Paralelo U',
        );
    } finally {
      db2.close();
    }

    const cookieDb2 = createDirectTestSession(
      db2Path,
      SEED_IDS.personas.docenteUno,
      sessionSecret,
    );

    const srv2 = spawnCompiledBackend({
      ...baseEnv,
      PORT: '3312',
      DATABASE_PATH: db2Path,
      GOOGLE_REDIRECT_URI: 'http://127.0.0.1:3312/api/auth/google/callback',
    });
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

  it('Escenario operativo 3: falla al arrancar sin credencial obligatoria de Google y oculta secretos', async () => {
    const dbPath = join(tempDir, 'google-fail.sqlite');
    const result = await new Promise<{ code: number | null; output: string }>(
      (resolveExit) => {
        const chunks: string[] = [];
        const child = spawn(process.execPath, ['dist/main.js'], {
          cwd: BACKEND_DIR,
          env: {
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
          stdio: ['ignore', 'pipe', 'pipe'],
        });
        child.stdout?.on('data', (c: Buffer) => chunks.push(c.toString('utf8')));
        child.stderr?.on('data', (c: Buffer) => chunks.push(c.toString('utf8')));
        child.once('exit', (code) =>
          resolveExit({ code, output: chunks.join('\n') }),
        );
      },
    );

    expect(result.code).toBe(1);
    expect(result.output).toContain('GOOGLE_CLIENT_SECRET');
    expect(result.output).not.toContain('SECRETO_GOOGLE_PROHIBIDO_111');
    expect(result.output).not.toContain('CLIENT_ID_PROHIBIDO_222');
  });
});
