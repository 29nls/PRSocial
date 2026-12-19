// Logika murni jembatan runner: tanpa jam, tanpa I/O, tanpa framework.
// Worker (Durable Object), server lokal, dan bridge.mjs memakai aturan yang sama.

export type BridgeLifecycle = 'idle' | 'starting' | 'running' | 'stopping' | 'error';
export type BridgeAction = 'start' | 'stop';

export interface BridgeCommand {
  id: number;
  action: BridgeAction;
  account: string | null;
  accounts: string[];
  createdAt: number;
}

export interface BridgeStateData {
  seq: number;
  command: BridgeCommand | null;
  seenAt: number;
  state: BridgeLifecycle;
  account: string | null;
  accounts: string[];
  pid: number | null;
  startedAt: string | null;
  exitCode: number | null;
  lastError: string | null;
  logs: string[];
}

export interface BridgeStatusView {
  ok: true;
  now: number;
  online: boolean;
  command: BridgeCommand | null;
  bridge: {
    state: BridgeLifecycle;
    account: string | null;
    accounts: string[];
    pid: number | null;
    startedAt: string | null;
    exitCode: number | null;
    lastError: string | null;
    logs: string[];
    updatedAt: number;
  };
}

export interface BridgeErrorBody {
  ok: false;
  error: string;
  message: string;
}

export interface BridgeResult {
  status: number;
  body: BridgeStatusView | BridgeErrorBody;
}

export const BRIDGE_ONLINE_TTL_MS = 15000;
export const BRIDGE_ACCOUNT_PATTERN = /^[A-Za-z0-9._]{1,30}$/;
export const BRIDGE_MAX_ACCOUNTS = 50;
export const BRIDGE_MAX_BODY_BYTES = 65536;
export const BRIDGE_LOG_LIMIT = 40;
export const BRIDGE_LOG_LINE_MAX = 400;
export const BRIDGE_LAST_ERROR_MAX = 300;
export const BRIDGE_STARTED_AT_MAX = 40;

const LIFECYCLES: BridgeLifecycle[] = ['idle', 'starting', 'running', 'stopping', 'error'];

export function initialBridgeState(): BridgeStateData {
  return {
    seq: 0,
    command: null,
    seenAt: 0,
    state: 'idle',
    account: null,
    accounts: [],
    pid: null,
    startedAt: null,
    exitCode: null,
    lastError: null,
    logs: [],
  };
}

export function isValidBridgeAccount(value: unknown): value is string {
  return typeof value === 'string' && BRIDGE_ACCOUNT_PATTERN.test(value);
}

function sanitizeAccounts(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const item of value) {
    if (out.length >= BRIDGE_MAX_ACCOUNTS) break;
    if (!isValidBridgeAccount(item) || seen.has(item)) continue;
    seen.add(item);
    out.push(item);
  }
  return out;
}

function parseStartAccounts(value: unknown): string[] | null {
  const raw = Array.isArray(value) ? value : [value];
  if (raw.length === 0 || raw.length > BRIDGE_MAX_ACCOUNTS) return null;
  const out: string[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    if (!isValidBridgeAccount(item)) return null;
    if (!seen.has(item)) {
      seen.add(item);
      out.push(item);
    }
  }
  return out.length ? out : null;
}

export function bridgeOnline(data: BridgeStateData, now: number): boolean {
  return data.seenAt > 0 && now - data.seenAt <= BRIDGE_ONLINE_TTL_MS;
}

function boundedText(value: unknown, max: number): string | null {
  if (typeof value !== 'string') return null;
  if (value.length === 0 || value.length > max) return null;
  return value;
}

function positiveInt(value: unknown): number | null {
  return typeof value === 'number' && Number.isInteger(value) && value > 0 ? value : null;
}

function intOrNull(value: unknown): number | null {
  return typeof value === 'number' && Number.isInteger(value) && Number.isFinite(value) ? value : null;
}

function lifecycle(value: unknown): BridgeLifecycle {
  return typeof value === 'string' && (LIFECYCLES as string[]).includes(value)
    ? (value as BridgeLifecycle)
    : 'idle';
}

function sanitizeLogs(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.slice(-BRIDGE_LOG_LIMIT).map((line) => {
    let text: string;
    try {
      text = String(line ?? '');
    } catch {
      text = '';
    }
    return text.slice(0, BRIDGE_LOG_LINE_MAX);
  });
}

function readField(input: unknown, key: string): unknown {
  return input !== null && typeof input === 'object' && key in input ? input[key] : undefined;
}

function copyCommand(command: BridgeCommand | null): BridgeCommand | null {
  return command ? { ...command, accounts: [...command.accounts] } : null;
}

export function bridgeStatus(data: BridgeStateData, now: number): BridgeStatusView {
  return {
    ok: true,
    now,
    online: bridgeOnline(data, now),
    command: copyCommand(data.command),
    bridge: {
      state: data.state,
      account: data.account,
      accounts: [...data.accounts],
      pid: data.pid,
      startedAt: data.startedAt,
      exitCode: data.exitCode,
      lastError: data.lastError,
      logs: [...data.logs],
      updatedAt: data.seenAt,
    },
  };
}

function fail(status: number, error: string, message: string): BridgeResult {
  return { status, body: { ok: false, error, message } };
}

function bridgeOffline(): BridgeResult {
  return fail(409, 'bridge_offline', 'Bridge lokal belum terhubung. Jalankan node bridge.mjs di komputer ini.');
}

function runnerBusy(): BridgeResult {
  return fail(409, 'runner_busy', 'Runner masih berjalan atau perintah sebelumnya belum selesai.');
}

function pendingCommand(data: BridgeStateData, action: BridgeAction, accounts: string[], now: number): BridgeCommand {
  const id = data.seq + 1;
  data.seq = id;
  data.command = { id, action, account: accounts.length ? accounts[0] : null, accounts: [...accounts], createdAt: now };
  return data.command;
}

export function startBridge(data: BridgeStateData, account: unknown, now: number): BridgeResult {
  const accounts = parseStartAccounts(account);
  if (!accounts) {
    return fail(400, 'invalid_account', 'Username Instagram tidak valid.');
  }
  if (!bridgeOnline(data, now)) return bridgeOffline();
  if (data.command || ['running', 'starting', 'stopping'].includes(data.state)) return runnerBusy();
  pendingCommand(data, 'start', accounts, now);
  return { status: 200, body: bridgeStatus(data, now) };
}

export function stopBridge(data: BridgeStateData, now: number): BridgeResult {
  if (!bridgeOnline(data, now)) return bridgeOffline();
  if (data.command) return runnerBusy();
  if (!['running', 'starting', 'stopping'].includes(data.state)) {
    return fail(409, 'runner_not_running', 'Runner tidak sedang berjalan.');
  }
  pendingCommand(data, 'stop', [], now);
  return { status: 200, body: bridgeStatus(data, now) };
}

export interface BridgePollResult {
  ok: true;
  now: number;
  command: BridgeCommand | null;
}

export function pollBridge(data: BridgeStateData, payload: unknown, now: number): BridgePollResult {
  data.seenAt = now;
  const accountRaw = readField(payload, 'account');
  data.state = lifecycle(readField(payload, 'state'));
  data.account = isValidBridgeAccount(accountRaw) ? accountRaw : null;
  data.accounts = sanitizeAccounts(readField(payload, 'accounts'));
  if (!data.accounts.length && data.account) data.accounts = [data.account];
  data.pid = positiveInt(readField(payload, 'pid'));
  data.startedAt = boundedText(readField(payload, 'startedAt'), BRIDGE_STARTED_AT_MAX);
  data.exitCode = intOrNull(readField(payload, 'exitCode'));
  data.lastError = boundedText(readField(payload, 'lastError'), BRIDGE_LAST_ERROR_MAX);
  data.logs = sanitizeLogs(readField(payload, 'logs'));

  const ackRaw = readField(payload, 'ackCommandId');
  const ack = typeof ackRaw === 'number' && Number.isInteger(ackRaw) ? ackRaw : 0;
  if (data.command && ack === data.command.id) data.command = null;

  return { ok: true, now, command: copyCommand(data.command) };
}

// Dipakai Durable Object saat memuat state dari storage; nilai rusak kembali ke awal.
export function restoreBridgeState(value: unknown): BridgeStateData {
  const base = initialBridgeState();
  if (value === null || typeof value !== 'object') return base;
  const seq = readField(value, 'seq');
  const seenAt = readField(value, 'seenAt');
  base.seq = typeof seq === 'number' && Number.isInteger(seq) && seq >= 0 ? seq : 0;
  base.seenAt = typeof seenAt === 'number' && Number.isFinite(seenAt) && seenAt >= 0 ? seenAt : 0;
  const accountRaw = readField(value, 'account');
  base.state = lifecycle(readField(value, 'state'));
  base.account = isValidBridgeAccount(accountRaw) ? accountRaw : null;
  base.accounts = sanitizeAccounts(readField(value, 'accounts'));
  if (!base.accounts.length && base.account) base.accounts = [base.account];
  base.pid = positiveInt(readField(value, 'pid'));
  base.startedAt = boundedText(readField(value, 'startedAt'), BRIDGE_STARTED_AT_MAX);
  base.exitCode = intOrNull(readField(value, 'exitCode'));
  base.lastError = boundedText(readField(value, 'lastError'), BRIDGE_LAST_ERROR_MAX);
  base.logs = sanitizeLogs(readField(value, 'logs'));

  const command = readField(value, 'command');
  if (command !== null && typeof command === 'object') {
    const idRaw = readField(command, 'id');
    const id = typeof idRaw === 'number' && Number.isInteger(idRaw) && idRaw > 0 ? idRaw : 0;
    const actionRaw = readField(command, 'action');
    const action = actionRaw === 'start' || actionRaw === 'stop' ? actionRaw : null;
    if (id > 0 && action) {
      const account = readField(command, 'account');
      const createdAt = readField(command, 'createdAt');
      const commandAccounts = sanitizeAccounts(readField(command, 'accounts'));
      const resolvedAccount = action === 'start' && isValidBridgeAccount(account) ? account : null;
      const resolvedAccounts = action === 'start'
        ? (commandAccounts.length ? commandAccounts : (resolvedAccount ? [resolvedAccount] : []))
        : [];
      base.command = {
        id,
        action,
        account: resolvedAccount ?? (resolvedAccounts.length ? resolvedAccounts[0] : null),
        accounts: resolvedAccounts,
        createdAt: typeof createdAt === 'number' && Number.isFinite(createdAt) ? createdAt : 0,
      };
    }
  }
  return base;
}
