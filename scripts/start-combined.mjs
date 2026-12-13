import { spawn, spawnSync } from 'node:child_process';

const bootstrap = spawnSync(process.execPath, ['dist/database/bootstrap-prod.cli.js'], {
  stdio: 'inherit',
  env: process.env,
});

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

function shutdown(signal, exitCode) {
  if (shuttingDown) return;
  shuttingDown = true;
  if (!api.killed) api.kill(signal);
  if (!worker.killed) worker.kill(signal);
  setTimeout(() => process.exit(exitCode), 5000).unref();
}

process.on('SIGTERM', () => shutdown('SIGTERM', 0));
process.on('SIGINT', () => shutdown('SIGINT', 0));

api.on('exit', (code) => {
  if (!shuttingDown) shutdown('SIGTERM', code ?? 1);
  else process.exit(code ?? 0);
});

worker.on('exit', (code) => {
  if (!shuttingDown) shutdown('SIGTERM', code ?? 1);
});
