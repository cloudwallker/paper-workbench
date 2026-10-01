import { build } from 'vite';
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import electron from 'electron';

const scriptPath = fileURLToPath(import.meta.url);
const projectDir = path.resolve(path.dirname(scriptPath), '..');

// Development uses the same local assets, protocol and sandbox as production.
// A failed build stops before launch, so a stale interface cannot look current.
export async function startDevelopment({ buildRenderer = build, launch = spawn, electronPath = electron, environment = process.env } = {}) {
  await buildRenderer({ root: projectDir });
  const env = { ...environment };
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.PAPER_DEV_SERVER;
  return launch(electronPath, [projectDir], { cwd: projectDir, stdio: 'inherit', env, windowsHide: true });
}

if (process.argv[1] && path.resolve(process.argv[1]) === scriptPath) {
  try {
    const child = await startDevelopment();
    child.once('error', () => { console.error('开发窗口启动失败，请检查 Electron 安装与系统权限。'); process.exitCode = 1; });
    child.once('exit', code => { process.exitCode = code ?? 1; });
    for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => { if (!child.killed) child.kill(); });
  } catch {
    console.error('开发构建失败，应用窗口未启动。');
    process.exitCode = 1;
  }
}
