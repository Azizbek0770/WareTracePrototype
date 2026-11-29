import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const rootDir = process.cwd();
const backendDir = path.join(rootDir, 'backend');
const args = new Set(process.argv.slice(2));
const backendOnly = args.has('--backend-only');
const prodMode = args.has('--prod');

function resolvePython() {
  const candidates =
    process.platform === 'win32'
      ? [path.join(rootDir, '.venv', 'Scripts', 'python.exe'), 'python']
      : [path.join(rootDir, '.venv', 'bin', 'python'), 'python3', 'python'];
  for (const c of candidates) {
    if (!c.includes(path.sep) || fs.existsSync(c)) {
      return c;
    }
  }
  return 'python';
}

const py = resolvePython();
const backendPort = prodMode ? process.env.PORT || '8000' : process.env.BACKEND_PORT || '8000';
const backendHost = prodMode ? '0.0.0.0' : '127.0.0.1';
const frontendPort = process.env.PORT || '3000';

function runSync(cmd, cmdArgs, cwd) {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, cmdArgs, { cwd, stdio: 'inherit', shell: false });
    child.on('exit', (code) => {
      if (code === 0) resolve();
      else reject(new Error(`${cmd} ${cmdArgs.join(' ')} exited with code ${code}`));
    });
  });
}

async function main() {
  if (args.has('--test-backend')) {
    await runSync(py, ['-m', 'pytest', '-c', 'pytest.ini', 'tests', '-v'], backendDir);
    return;
  }

  await runSync(py, ['manage.py', 'migrate', '--noinput'], backendDir);
  await runSync(py, ['manage.py', 'seed_waretrace'], backendDir);

  const children = [];
  const shutdown = (signal = 'SIGTERM') => {
    for (const child of children) {
      if (!child.killed) {
        child.kill(signal);
      }
    }
  };

  process.on('SIGINT', () => {
    shutdown('SIGINT');
    process.exit(0);
  });
  process.on('SIGTERM', () => {
    shutdown('SIGTERM');
    process.exit(0);
  });

  const backend = spawn(
    py,
    [
      '-m',
      'uvicorn',
      'config.asgi:application',
      '--host',
      backendHost,
      '--port',
      backendPort,
      '--ws',
      'websockets',
    ],
    {
      cwd: backendDir,
      stdio: 'inherit',
      env: {
        ...process.env,
        ...(prodMode ? { WARETRACE_SERVE_SPA: process.env.WARETRACE_SERVE_SPA || 'true' } : {}),
      },
    },
  );
  children.push(backend);

  if (backendOnly || prodMode) {
    backend.on('exit', (code) => process.exit(code ?? 0));
    return;
  }

  const viteBin = path.join(
    rootDir,
    'node_modules',
    '.bin',
    process.platform === 'win32' ? 'vite.cmd' : 'vite',
  );
  const frontend = spawn(viteBin, ['--port', frontendPort, '--host', '0.0.0.0'], {
    cwd: rootDir,
    stdio: 'inherit',
    shell: process.platform === 'win32',
    env: {
      ...process.env,
      VITE_BACKEND_URL: process.env.VITE_BACKEND_URL || `http://127.0.0.1:${backendPort}`,
      VITE_BACKEND_WS_URL: process.env.VITE_BACKEND_WS_URL || `ws://127.0.0.1:${backendPort}`,
    },
  });
  children.push(frontend);

  const onChildExit = (name) => (code) => {
    console.error(`[WARETRACE] ${name} exited with code ${code}`);
    shutdown();
    process.exit(code ?? 1);
  };
  backend.on('exit', onChildExit('Django ASGI'));
  frontend.on('exit', onChildExit('Vite Dev Server'));
}

main().catch((err) => {
  console.error('Failed to run WARETRACE runner:', err);
  process.exit(1);
});
