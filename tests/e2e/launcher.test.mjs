import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { join, resolve, relative, isAbsolute } from 'node:path';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';

const execute = promisify(execFile);
const ROOT = resolve(fileURLToPath(new URL('../../', import.meta.url)));
const TEST_ROOT = join(ROOT, 'test-results');
const launcher = join(ROOT, '启动阅读器.cmd');
const executable = join(ROOT, 'release', 'v2', 'win-unpacked', '论文AI阅读器.exe');
const quotePs = value => `'${value.replaceAll("'", "''")}'`;

async function ownedProcessTree(helperPid) {
  const script = `
    $taskExe = ${quotePs(executable)}
    $taskRoots = @(Get-CimInstance Win32_Process -Filter 'ParentProcessId=${helperPid}' | Where-Object { $_.ExecutablePath -eq $taskExe })
    $taskAll = @($taskRoots | ForEach-Object { [int]$_.ProcessId })
    $taskNext = @($taskAll)
    while ($taskNext.Count -gt 0) {
      $taskAdded = @()
      foreach ($taskParent in $taskNext) {
        $taskChildren = @(Get-CimInstance Win32_Process -Filter ('ParentProcessId=' + $taskParent) | Where-Object { $_.ExecutablePath -eq $taskExe })
        foreach ($taskChild in $taskChildren) {
          if ($taskAll -notcontains [int]$taskChild.ProcessId) { $taskAdded += [int]$taskChild.ProcessId; $taskAll += [int]$taskChild.ProcessId }
        }
      }
      $taskNext = @($taskAdded)
    }
    ConvertTo-Json -InputObject @($taskAll) -Compress
  `;
  const result = await execute('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { windowsHide: true, timeout: 15000 });
  return JSON.parse(result.stdout.trim() || '[]');
}

async function stopOwnedTree(pids) {
  if (!pids.length) return;
  assert.ok(pids.every(pid => Number.isSafeInteger(pid) && pid > 0));
  const script = `
    $taskExe = ${quotePs(executable)}
    foreach ($taskPid in @(${pids.join(',')})) {
      $taskProcess = Get-CimInstance Win32_Process -Filter ('ProcessId=' + $taskPid)
      if ($taskProcess -and $taskProcess.ExecutablePath -eq $taskExe) { Stop-Process -Id $taskPid -Force -ErrorAction SilentlyContinue }
    }
  `;
  await execute('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { windowsHide: true, timeout: 15000 });
}

test('原生批处理启动入口能解析并启动隔离桌面，无 inspector 或远程调试', { timeout: 60000, skip: process.platform !== 'win32' || !existsSync(executable) }, async () => {
  mkdirSync(TEST_ROOT, { recursive: true });
  const dataDir = mkdtempSync(join(TEST_ROOT, 'launcher-profile-'));
  const environment = { ...process.env, PAPER_DATA_DIR: dataDir, PAPER_START_HIDDEN: '1' };
  // Retain all other inherited variables to isolate launcher formatting.
  environment.ELECTRON_RUN_AS_NODE = '1'; // Launcher must clear this inherited setting.
  const bytes = readFileSync(launcher);
  const text = bytes.toString('utf8');
  const child = spawn(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', `call "${launcher}"`], {
    cwd: ROOT, env: environment, windowsHide: true, windowsVerbatimArguments: true, stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stdout = '', stderr = '', owned = [];
  child.stdout.on('data', part => { if (stdout.length < 32768) stdout += part.toString(); });
  child.stderr.on('data', part => { if (stderr.length < 32768) stderr += part.toString(); });
  try {
    const exitCode = await new Promise((resolveExit, reject) => {
      const timer = setTimeout(() => reject(new Error('Launcher batch did not exit within 10 seconds')), 10000);
      child.once('error', error => { clearTimeout(timer); reject(error); });
      child.once('exit', code => { clearTimeout(timer); resolveExit(code); });
    });
    const database = join(dataDir, 'research.db');
    for (let attempt = 0; attempt < 40 && !existsSync(database); attempt++) await delay(100);
    owned = await ownedProcessTree(child.pid);
    console.log(JSON.stringify({
      batchExitCode: exitCode,
      crlfCount: (text.match(/\r\n/g) ?? []).length,
      bareLfCount: (text.match(/(?<!\r)\n/g) ?? []).length,
      utf8Bom: bytes[0] === 239 && bytes[1] === 187 && bytes[2] === 191,
      databaseCreated: existsSync(database),
      ownedProcesses: owned.length,
      stdoutBytes: Buffer.byteLength(stdout), stderrBytes: Buffer.byteLength(stderr),
      runAsNodeInherited: Object.hasOwn(environment, 'ELECTRON_RUN_AS_NODE'),
    }));
    assert.equal(exitCode, 0, '原生 CMD 必须成功解析启动脚本');
    assert.equal((text.match(/(?<!\r)\n/g) ?? []).length, 0, '启动器必须保留CRLF，防止Windows解析闪退');
    assert.equal(existsSync(database), true, '实际打包程序应启动并创建新的隔离数据库');
    assert.ok(owned.length > 0, '启动的原生应用应仍存活，而非启动即退出');
  } finally {
    if (!owned.length && child.pid) owned = await ownedProcessTree(child.pid);
    await stopOwnedTree(owned);
    if (child.exitCode === null) child.kill();
    const local = relative(TEST_ROOT, resolve(dataDir));
    assert.ok(local && !local.startsWith('..') && !isAbsolute(local));
    for (let attempt = 0; ; attempt++) {
      try { rmSync(dataDir, { recursive: true, force: true }); break; }
      catch (error) { if (attempt >= 9 || !['EBUSY', 'EPERM', 'ENOTEMPTY'].includes(error.code)) throw error; await delay(100); }
    }
  }
});
