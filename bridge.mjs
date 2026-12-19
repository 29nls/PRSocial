// Bridge lokal PR.SOCIAL: polling keluar ke Worker untuk menerima perintah
// start/stop runner.mjs. Tidak membuka port masuk di komputer ini.
// Key dibaca dari .env (PRSOCIAL_API_KEY) dan tidak pernah dicetak.
import { spawn } from 'node:child_process';
import { existsSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  BRIDGE_LAST_ERROR_MAX,
  BRIDGE_LOG_LIMIT,
  BRIDGE_LOG_LINE_MAX,
  isValidBridgeAccount,
} from './bridge-core.ts';

function loadEnv() {
  try {
    if (typeof process.loadEnvFile === 'function') {
      process.loadEnvFile();
      return;
    }
    throw new Error('process.loadEnvFile tidak tersedia');
  } catch {
    try {
      const text = readFileSync('./.env', 'utf8');
      for (const line of text.split(/\r?\n/)) {
        const match = line.match(/^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/);
        if (!match || process.env[match[1]] !== undefined) continue;
        let value = match[2].trim();
        if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
          value = value.slice(1, -1);
        }
        process.env[match[1]] = value;
      }
    } catch {}
  }
}

loadEnv();

const DASHBOARD = (process.env.PRSOCIAL_DASHBOARD || 'https://prsocial-dashboard.maceng.workers.dev').replace(/\/+$/, '');
const API_KEY = (process.env.PRSOCIAL_API_KEY || '').trim();
const POLL_MS = (() => {
  const value = Number(process.env.PRSOCIAL_BRIDGE_POLL_MS);
  return Number.isFinite(value) && value > 0 ? Math.floor(value) : 3000;
})();
const RUNNER_PATH = process.env.PRSOCIAL_BRIDGE_RUNNER || join(dirname(fileURLToPath(import.meta.url)), 'runner.mjs');
const PID_FILE = join(homedir(), '.prsocial-bridge.pid');
const POLL_TIMEOUT_MS = 10000;
const STOP_GRACE_MS = 8000;
const ERROR_LOG_INTERVAL_MS = 60000;

const status = {
  state: 'idle',
  account: null,
  pid: null,
  startedAt: null,
  exitCode: null,
  lastError: null,
  logs: [],
};

let child = null;
let stopTimer = null;
let stopLoop = false;
let killingForStop = false;
let lastCommandId = 0;
let ackCommandId = 0;
let lastErrorLogAt = 0;

function pushLog(line) {
  const text = String(line ?? '').slice(0, BRIDGE_LOG_LINE_MAX);
  if (!text) return;
  status.logs.push(text);
  if (status.logs.length > BRIDGE_LOG_LIMIT) status.logs.splice(0, status.logs.length - BRIDGE_LOG_LIMIT);
  console.log(text);
}

// Galat jaringan bisa berulang tiap polling; cukup tampil sekali per menit.
function errorLog(message) {
  const now = Date.now();
  if (now - lastErrorLogAt < ERROR_LOG_INTERVAL_MS) return;
  lastErrorLogAt = now;
  console.error(`[bridge] ${message}`);
  pushLog(`[bridge] ${message}`);
}

function trimError(message) {
  return String(message ?? '').slice(0, BRIDGE_LAST_ERROR_MAX);
}

function sleep(ms) {
  return new Promise((resolveSleep) => setTimeout(resolveSleep, ms));
}

function createLineReader(onLine) {
  let buffer = '';
  return {
    push(chunk) {
      buffer += chunk;
      let index;
      while ((index = buffer.indexOf('\n')) !== -1) {
        let line = buffer.slice(0, index);
        buffer = buffer.slice(index + 1);
        if (line.endsWith('\r')) line = line.slice(0, -1);
        if (line.length > 0) onLine(line);
      }
      if (buffer.length > 8192) {
        onLine(buffer.slice(0, 8192));
        buffer = '';
      }
    },
    flush() {
      if (buffer.length > 0) onLine(buffer);
      buffer = '';
    },
  };
}

function acquirePidLock() {
  try {
    const existing = Number(readFileSync(PID_FILE, 'utf8').trim());
    if (Number.isInteger(existing) && existing > 0 && existing !== process.pid) {
      let alive = false;
      try {
        process.kill(existing, 0);
        alive = true;
      } catch (err) {
        alive = err && err.code === 'EPERM';
      }
      if (alive) {
        console.error(`Bridge lain sudah berjalan (PID ${existing}). Hentikan dulu atau hapus ${PID_FILE}.`);
        return false;
      }
    }
  } catch {}
  writeFileSync(PID_FILE, String(process.pid));
  return true;
}

function releasePidLock() {
  try {
    if (readFileSync(PID_FILE, 'utf8').trim() === String(process.pid)) unlinkSync(PID_FILE);
  } catch {}
}

function clearStopTimer() {
  if (stopTimer) {
    clearTimeout(stopTimer);
    stopTimer = null;
  }
}

function killChildGroup(signal) {
  if (!child || !child.pid) return;
  if (process.platform === 'win32') {
    try {
      child.kill(signal);
    } catch {}
    return;
  }
  try {
    process.kill(-child.pid, signal);
  } catch {
    try {
      child.kill(signal);
    } catch {}
  }
}

function failStart(message) {
  status.state = 'error';
  status.pid = null;
  status.lastError = trimError(message);
  pushLog(status.lastError);
}

function startRunner(account) {
  if (child) {
    pushLog('Runner masih berjalan.');
    return;
  }
  if (!isValidBridgeAccount(account)) {
    status.state = 'error';
    status.account = null;
    failStart('Username Instagram tidak valid.');
    return;
  }
  const profileDir = join(homedir(), `.prsocial-ig-${account}`);
  status.account = account;
  if (!existsSync(profileDir)) {
    status.startedAt = null;
    status.exitCode = null;
    failStart(`Profil ${profileDir} belum ada. Jalankan login Instagram dulu.`);
    return;
  }

  const env = { ...process.env };
  env.PRSOCIAL_PROFILE = profileDir;
  env.PRSOCIAL_DASHBOARD = DASHBOARD;
  if (env.PRSOCIAL_WATCH_CYCLES === undefined) env.PRSOCIAL_WATCH_CYCLES = '0';
  if (env.PRSOCIAL_MAX_ORDERS === undefined) env.PRSOCIAL_MAX_ORDERS = '0';
  if (env.PRSOCIAL_HEADLESS === undefined) env.PRSOCIAL_HEADLESS = '0';

  status.state = 'starting';
  status.pid = null;
  status.startedAt = new Date().toISOString();
  status.exitCode = null;
  status.lastError = null;
  pushLog(`Menjalankan runner untuk @${account}`);

  let proc;
  try {
    proc = spawn(process.execPath, [RUNNER_PATH, '--watch'], {
      detached: process.platform !== 'win32',
      stdio: ['ignore', 'pipe', 'pipe'],
      env,
    });
  } catch (err) {
    failStart(`Gagal menjalankan runner: ${err && err.message ? err.message : err}`);
    return;
  }

  child = proc;
  killingForStop = false;
  status.pid = proc.pid ?? null;
  status.state = 'running';

  const stdout = createLineReader((line) => pushLog(line));
  const stderr = createLineReader((line) => pushLog(line));
  proc.stdout.setEncoding('utf8');
  proc.stderr.setEncoding('utf8');
  proc.stdout.on('data', (chunk) => stdout.push(chunk));
  proc.stderr.on('data', (chunk) => stderr.push(chunk));

  proc.on('error', (err) => {
    if (child !== proc) return;
    stdout.flush();
    stderr.flush();
    child = null;
    clearStopTimer();
    killingForStop = false;
    failStart(`Gagal menjalankan runner: ${err && err.message ? err.message : err}`);
  });

  proc.on('exit', (code, signal) => {
    stdout.flush();
    stderr.flush();
    if (child !== proc) return;
    child = null;
    clearStopTimer();
    status.pid = null;
    status.exitCode = Number.isInteger(code) ? code : null;
    const reason = code ?? signal ?? 'unknown';
    if (killingForStop) {
      killingForStop = false;
      status.state = 'idle';
      status.lastError = null;
      pushLog(`Runner berhenti (kode ${reason}).`);
    } else if (code === 0) {
      status.state = 'idle';
      pushLog('Runner selesai.');
    } else {
      status.state = 'error';
      status.lastError = trimError(`Runner berhenti dengan kode ${reason}.`);
      pushLog(status.lastError);
    }
  });
}

function stopRunner() {
  if (!child) {
    status.state = 'idle';
    status.pid = null;
    return;
  }
  if (killingForStop) return;
  killingForStop = true;
  status.state = 'stopping';
  pushLog('Menghentikan runner.');
  killChildGroup('SIGTERM');
  clearStopTimer();
  stopTimer = setTimeout(() => {
    if (child && killingForStop) {
      pushLog('Runner belum berhenti, kirim SIGKILL.');
      killChildGroup('SIGKILL');
    }
  }, STOP_GRACE_MS);
}

function acceptCommand(command) {
  if (!command || typeof command !== 'object' || typeof command.id !== 'number') return;
  ackCommandId = command.id;
  if (command.id <= lastCommandId) return;
  lastCommandId = command.id;
  if (command.action === 'start') startRunner(command.account);
  else if (command.action === 'stop') stopRunner();
}

async function pollOnce() {
  const res = await fetch(`${DASHBOARD}/bridge/poll`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${API_KEY}` },
    body: JSON.stringify({
      ackCommandId,
      state: status.state,
      account: status.account,
      pid: status.pid,
      startedAt: status.startedAt,
      exitCode: status.exitCode,
      lastError: status.lastError,
      logs: status.logs,
    }),
    signal: AbortSignal.timeout(POLL_TIMEOUT_MS),
  });
  if (!res.ok) {
    let detail = '';
    try {
      const data = await res.json();
      if (data && typeof data.message === 'string') detail = `: ${data.message}`;
    } catch {}
    errorLog(`Poll gagal (HTTP ${res.status})${detail}`);
    return;
  }
  const data = await res.json();
  if (data && data.ok && data.command) acceptCommand(data.command);
}

async function runLoop() {
  while (!stopLoop) {
    try {
      await pollOnce();
    } catch (err) {
      errorLog(`Poll gagal: ${err && err.message ? err.message : err}`);
    }
    if (stopLoop) break;
    await sleep(POLL_MS);
  }
}

async function shutdown(signal) {
  if (stopLoop) return;
  stopLoop = true;
  console.log(`Bridge berhenti (${signal}).`);
  clearStopTimer();
  if (child && child.pid) {
    killingForStop = true;
    killChildGroup('SIGTERM');
    const exited = new Promise((resolveExit) => child.once('exit', resolveExit));
    await Promise.race([exited, sleep(2000)]);
    if (child && child.pid) killChildGroup('SIGKILL');
  }
  releasePidLock();
  process.exit(0);
}

function main() {
  if (!API_KEY) {
    console.error('PRSOCIAL_API_KEY belum diatur di .env.');
    process.exitCode = 1;
    return;
  }
  if (!acquirePidLock()) {
    process.exitCode = 1;
    return;
  }
  process.on('SIGINT', () => { shutdown('SIGINT'); });
  process.on('SIGTERM', () => { shutdown('SIGTERM'); });
  console.log(`Bridge lokal aktif. Dashboard: ${DASHBOARD} (polling ${POLL_MS} ms)`);
  runLoop();
}

const invokedDirectly = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invokedDirectly) main();
