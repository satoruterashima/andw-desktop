// Builds the renderer with the *development* React build (StrictMode double
// effects active), runs the dev-only E2E, then restores the production build.
import { spawnSync } from 'node:child_process';

const run = (cmd, args, env = {}) => {
  const r = spawnSync(cmd, args, { stdio: 'inherit', shell: true, env: { ...process.env, ...env } });
  return r.status ?? 1;
};

let status = run('npx', ['vite', 'build'], { NODE_ENV: 'development' });
if (status === 0) status = run('node', ['scripts/build-electron.mjs']);
if (status === 0) status = run('npx', ['playwright', 'test', 'strictmode-dev'], { ANDW_DEV_BUILD: '1' });
const restore = run('npm', ['run', 'build']);
process.exit(status !== 0 ? status : restore);
