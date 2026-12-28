import { spawn, spawnSync } from 'node:child_process';

const bootstrap = spawnSync(
  process.execPath,
  ['dist/database/bootstrap-prod.cli.js'],
  {
    stdio: 'inherit',
    env: process.env,
  },
);

if (bootstrap.status !== 0) {
  process.exit(bootstrap.status ?? 1);
}

const api = spawn(process.execPath, ['dist/main.js'], {
  stdio: 'inherit',
  env: process.env,
});

const worker = spawn(process.execPath, ['dist/worker.main.js'], {
  stdio: 'inherit',
  env: process.env,
});

let shuttingDown = false;
let firstFailureCode: number | null = null;
let apiExited = false;
let workerExited = false;

function recordExitCode(code: number | null, signal: NodeJS.Signals | null) {
  const normalized = typeof code === 'number' ? code : signal ? 1 : 0;
  if (normalized !== 0 && firstFailureCode === null) {
    firstFailureCode = normalized;
  }
  return normalized;
}

function shutdown(signal: NodeJS.Signals, exitCode: number) {
  if (exitCode !== 0 && firstFailureCode === null) {
    firstFailureCode = exitCode;
  }
  if (shuttingDown) return;
  shuttingDown = true;
  if (!apiExited && !api.killed) api.kill(signal);
  if (!workerExited && !worker.killed) worker.kill(signal);
  setTimeout(() => process.exit(firstFailureCode ?? exitCode), 5000).unref();
}

function maybeFinalize() {
  if (apiExited && workerExited) {
    process.exit(firstFailureCode ?? 0);
  }
}

process.on('SIGTERM', () => shutdown('SIGTERM', 0));
process.on('SIGINT', () => shutdown('SIGINT', 0));

api.on('exit', (code, signal) => {
  apiExited = true;
  const exitCode = recordExitCode(code, signal);
  if (!shuttingDown) {
    shutdown('SIGTERM', exitCode || 1);
  }
  maybeFinalize();
});

worker.on('exit', (code, signal) => {
  workerExited = true;
  const exitCode = recordExitCode(code, signal);
  if (!shuttingDown) {
    shutdown('SIGTERM', exitCode || 1);
  }
  maybeFinalize();
});
