// Self-check logika bridge: node --test bridge.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  BRIDGE_LOG_LIMIT,
  BRIDGE_LOG_LINE_MAX,
  BRIDGE_ONLINE_TTL_MS,
  bridgeOnline,
  bridgeStatus,
  initialBridgeState,
  pollBridge,
  restoreBridgeState,
  startBridge,
  stopBridge,
} from './bridge-core.ts';

const T = 1_000_000;
const ACCOUNT = 'hujansegerareda';

function onlineState(now = T, extra = {}) {
  const state = initialBridgeState();
  pollBridge(state, { state: 'idle', logs: [] }, now);
  if (extra) Object.assign(state, extra);
  return state;
}

function runningState(now = T) {
  const state = initialBridgeState();
  pollBridge(state, { state: 'running', account: ACCOUNT, pid: 4321, startedAt: '2026-12-19T10:00:00.000Z' }, now);
  return state;
}

test('state awal: offline, idle, command kosong', () => {
  const state = initialBridgeState();
  assert.deepEqual(state, {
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
  });
  assert.equal(bridgeOnline(state, T), false);
  const view = bridgeStatus(state, T);
  assert.deepEqual(view, {
    ok: true,
    now: T,
    online: false,
    command: null,
    bridge: {
      state: 'idle',
      account: null,
      accounts: [],
      pid: null,
      startedAt: null,
      exitCode: null,
      lastError: null,
      logs: [],
      updatedAt: 0,
    },
  });
});

test('batas online 15000 ms, lebih dari itu offline', () => {
  const state = initialBridgeState();
  pollBridge(state, { state: 'idle' }, T);
  assert.equal(bridgeOnline(state, T), true);
  assert.equal(bridgeOnline(state, T + BRIDGE_ONLINE_TTL_MS), true);
  assert.equal(bridgeOnline(state, T + BRIDGE_ONLINE_TTL_MS + 1), false);
  assert.equal(bridgeStatus(state, T + 1).bridge.updatedAt, T);
});

test('start menolak username tidak valid dengan 400', () => {
  const state = onlineState();
  for (const value of ['', 'a b', 'a-b', 'a/b', 'a'.repeat(31), null, undefined, 123, {}]) {
    const res = startBridge(state, value, T);
    assert.equal(res.status, 400, JSON.stringify(value));
    assert.deepEqual(res.body, { ok: false, error: 'invalid_account', message: 'Username Instagram tidak valid.' });
  }
  assert.equal(state.command, null);
  assert.equal(state.seq, 0);
  // Username valid: titik dan garis bawah, panjang 30.
  for (const value of ['a', 'a.b_c', 'x'.repeat(30)]) {
    const fresh = onlineState();
    assert.equal(startBridge(fresh, value, T).status, 200, value);
  }
});

test('start ditolak saat bridge offline', () => {
  const state = initialBridgeState();
  const res = startBridge(state, ACCOUNT, T);
  assert.equal(res.status, 409);
  assert.deepEqual(res.body, {
    ok: false,
    error: 'bridge_offline',
    message: 'Bridge lokal belum terhubung. Jalankan node bridge.mjs di komputer ini.',
  });
  // Sudah pernah online tapi lewat 15 detik juga dianggap offline.
  const stale = onlineState(T);
  assert.equal(startBridge(stale, ACCOUNT, T + 15001).status, 409);
});

test('start membuat command pending dengan id berikutnya', () => {
  const state = onlineState();
  const res = startBridge(state, ACCOUNT, T + 5);
  assert.equal(res.status, 200);
  assert.equal(res.body.ok, true);
  assert.deepEqual(state.command, { id: 1, action: 'start', account: ACCOUNT, accounts: [ACCOUNT], createdAt: T + 5 });
  assert.equal(res.body.command.id, 1);
  assert.equal(res.body.command.action, 'start');
  assert.equal(res.body.online, true);
  assert.equal(res.body.now, T + 5);
});

test('start ditolak saat ada command pending atau runner aktif', () => {
  const pending = onlineState();
  startBridge(pending, ACCOUNT, T);
  const busy = startBridge(pending, ACCOUNT, T + 1);
  assert.equal(busy.status, 409);
  assert.deepEqual(busy.body, { ok: false, error: 'runner_busy', message: 'Runner masih berjalan atau perintah sebelumnya belum selesai.' });
  assert.equal(pending.seq, 1);

  for (const lifecycleState of ['running', 'starting', 'stopping']) {
    const state = initialBridgeState();
    pollBridge(state, { state: lifecycleState, account: ACCOUNT }, T);
    const res = startBridge(state, ACCOUNT, T + 1);
    assert.equal(res.status, 409, lifecycleState);
    assert.equal(res.body.error, 'runner_busy', lifecycleState);
  }
});

test('start menerima daftar akun sedangkan start tetap menolak daftar kosong atau rusak', () => {
  const state = onlineState();
  const res = startBridge(state, [ACCOUNT, 'akun_b', ACCOUNT], T + 7);
  assert.equal(res.status, 200);
  assert.deepEqual(state.command, {
    id: 1,
    action: 'start',
    account: ACCOUNT,
    accounts: [ACCOUNT, 'akun_b'],
    createdAt: T + 7,
  });
  assert.deepEqual(res.body.command.accounts, [ACCOUNT, 'akun_b']);

  for (const value of [[], ['akun_b', 'bad name'], ['x'.repeat(31)], Array.from({ length: 51 }, (_, i) => `akun${i}`)]) {
    const fresh = onlineState();
    const bad = startBridge(fresh, value, T + 1);
    assert.equal(bad.status, 400, JSON.stringify(value));
    assert.equal(bad.body.error, 'invalid_account');
    assert.equal(fresh.command, null);
  }
});

test('start diizinkan dari idle dan error', () => {
  for (const lifecycleState of ['idle', 'error']) {
    const state = initialBridgeState();
    pollBridge(state, { state: lifecycleState, lastError: 'gagal' }, T);
    const res = startBridge(state, ACCOUNT, T + 1);
    assert.equal(res.status, 200, lifecycleState);
    assert.equal(res.body.command.action, 'start');
  }
});

test('stop menolak offline, command pending, dan runner tidak berjalan', () => {
  const offline = initialBridgeState();
  assert.equal(stopBridge(offline, T).body.error, 'bridge_offline');

  const pending = onlineState();
  assert.equal(startBridge(pending, ACCOUNT, T + 1).status, 200);
  const res = stopBridge(pending, T + 2);
  assert.equal(res.status, 409);
  assert.equal(res.body.error, 'runner_busy');

  for (const lifecycleState of ['idle', 'error']) {
    const state = initialBridgeState();
    pollBridge(state, { state: lifecycleState }, T);
    const stopRes = stopBridge(state, T + 1);
    assert.equal(stopRes.status, 409, lifecycleState);
    assert.deepEqual(stopRes.body, { ok: false, error: 'runner_not_running', message: 'Runner tidak sedang berjalan.' });
  }
});

test('stop diizinkan saat running, starting, dan stopping', () => {
  for (const lifecycleState of ['running', 'starting', 'stopping']) {
    const state = initialBridgeState();
    pollBridge(state, { state: lifecycleState, account: ACCOUNT, pid: 99 }, T);
    const res = stopBridge(state, T + 2);
    assert.equal(res.status, 200, lifecycleState);
    assert.deepEqual(state.command, { id: 1, action: 'stop', account: null, accounts: [], createdAt: T + 2 });
    assert.equal(res.body.command.action, 'stop');
  }
});

test('id command naik berurutan setelah command di-ack', () => {
  const state = runningState();
  assert.equal(stopBridge(state, T + 1).status, 200);
  assert.equal(state.command.id, 1);
  const first = pollBridge(state, { ackCommandId: 1, state: 'stopping' }, T + 2);
  assert.equal(first.command, null);
  assert.equal(state.command, null);

  pollBridge(state, { state: 'idle' }, T + 3);
  const res = startBridge(state, ACCOUNT, T + 4);
  assert.equal(res.status, 200);
  assert.equal(state.command.id, 2);
});

test('poll memperbarui seenAt dan membersihkan semua field', () => {
  const state = initialBridgeState();
  const res = pollBridge(state, {
    ackCommandId: 0,
    state: 'running',
    account: ACCOUNT,
    pid: 4321,
    startedAt: '2026-12-19T10:00:00.000Z',
    exitCode: null,
    lastError: null,
    logs: ['satu', 'dua'],
  }, T + 77);
  assert.deepEqual(res, { ok: true, now: T + 77, command: null });
  assert.equal(state.seenAt, T + 77);
  assert.equal(state.state, 'running');
  assert.equal(state.account, ACCOUNT);
  assert.equal(state.pid, 4321);
  assert.equal(state.startedAt, '2026-12-19T10:00:00.000Z');
  assert.equal(state.exitCode, null);
  assert.equal(state.lastError, null);
  assert.deepEqual(state.logs, ['satu', 'dua']);
});

test('poll menyaring daftar akun dan memakai account lama sebagai fallback', () => {
  const state = initialBridgeState();
  pollBridge(state, {
    state: 'running',
    account: ACCOUNT,
    accounts: [ACCOUNT, 'akun_b', ACCOUNT],
  }, T);
  assert.deepEqual(state.accounts, [ACCOUNT, 'akun_b']);

  pollBridge(state, { state: 'running', account: ACCOUNT, accounts: ['bad name', 7] }, T + 1);
  assert.deepEqual(state.accounts, [ACCOUNT]);

  pollBridge(state, { state: 'idle' }, T + 2);
  assert.deepEqual(state.accounts, []);
});

test('poll memvalidasi state, account, pid, exitCode', () => {
  const state = initialBridgeState();
  pollBridge(state, {
    state: 'bogus',
    account: 'bad name!',
    pid: -5,
    exitCode: 1.5,
  }, T);
  assert.equal(state.state, 'idle');
  assert.equal(state.account, null);
  assert.equal(state.pid, null);
  assert.equal(state.exitCode, null);

  pollBridge(state, { state: 42, account: 7, pid: '12', exitCode: '3' }, T + 1);
  assert.equal(state.state, 'idle');
  assert.equal(state.account, null);
  assert.equal(state.pid, null);
  assert.equal(state.exitCode, null);

  pollBridge(state, { state: 'error', account: ACCOUNT, pid: 1, exitCode: 0 }, T + 2);
  assert.equal(state.state, 'error');
  assert.equal(state.account, ACCOUNT);
  assert.equal(state.pid, 1);
  assert.equal(state.exitCode, 0);
});

test('poll memotong startedAt dan lastError yang kepanjangan', () => {
  const state = initialBridgeState();
  pollBridge(state, { startedAt: 'a'.repeat(40), lastError: 'e'.repeat(300) }, T);
  assert.equal(state.startedAt.length, 40);
  assert.equal(state.lastError.length, 300);
  pollBridge(state, { startedAt: 'a'.repeat(41), lastError: 'e'.repeat(301) }, T + 1);
  assert.equal(state.startedAt, null);
  assert.equal(state.lastError, null);
  pollBridge(state, { startedAt: '', lastError: '' }, T + 2);
  assert.equal(state.startedAt, null);
  assert.equal(state.lastError, null);
});

test('logs dibatasi 40 baris terakhir dan tiap baris 400 karakter', () => {
  const state = initialBridgeState();
  const lines = Array.from({ length: 55 }, (_, i) => `baris-${i}`);
  lines.push('x'.repeat(500), undefined, 123);
  pollBridge(state, { logs: lines }, T);
  assert.equal(state.logs.length, BRIDGE_LOG_LIMIT);
  assert.equal(state.logs[state.logs.length - 3], 'x'.repeat(BRIDGE_LOG_LINE_MAX));
  assert.equal(state.logs[state.logs.length - 2], '');
  assert.equal(state.logs[state.logs.length - 1], '123');
  // Yang dipertahankan adalah 40 baris terakhir dari input.
  assert.equal(state.logs[0], 'baris-18');

  pollBridge(state, { logs: 'bukan array' }, T + 1);
  assert.deepEqual(state.logs, []);
});

test('poll mengabaikan payload rusak tanpa melempar', () => {
  for (const payload of [null, undefined, 'teks', 42, []]) {
    const state = initialBridgeState();
    const res = pollBridge(state, payload, T);
    assert.deepEqual(res, { ok: true, now: T, command: null });
    assert.equal(state.seenAt, T);
    assert.equal(state.state, 'idle');
    assert.deepEqual(state.logs, []);
  }
});

test('ack hanya membersihkan command dengan id yang sama', () => {
  const state = onlineState();
  startBridge(state, ACCOUNT, T + 1);
  const notAck = pollBridge(state, { ackCommandId: 0, state: 'idle' }, T + 2);
  assert.equal(notAck.command.id, 1);
  assert.notEqual(state.command, null);

  const wrongAck = pollBridge(state, { ackCommandId: 2, state: 'idle' }, T + 3);
  assert.equal(wrongAck.command.id, 1);

  // ack bawaan 0 juga tidak menghapus command id 1.
  const missing = pollBridge(state, { state: 'idle' }, T + 4);
  assert.equal(missing.command.id, 1);

  const acked = pollBridge(state, { ackCommandId: 1, state: 'idle' }, T + 5);
  assert.equal(acked.command, null);
  assert.equal(state.command, null);
});

test('poll mengembalikan salinan command, bukan referensi internal', () => {
  const state = onlineState();
  startBridge(state, ACCOUNT, T + 1);
  const res = pollBridge(state, { state: 'idle' }, T + 2);
  res.command.account = 'diubah';
  assert.equal(state.command.account, ACCOUNT);
});

test('restore menyusun ulang state tersimpan dan menolak data rusak', () => {
  const state = runningState();
  pollBridge(state, { state: 'running', account: ACCOUNT, pid: 55, logs: ['ok'] }, T + 1);
  stopBridge(state, T + 2);
  const restored = restoreBridgeState(JSON.parse(JSON.stringify(state)));
  assert.deepEqual(restored, state);

  const legacyCommand = restoreBridgeState({
    state: 'idle',
    command: { id: 3, action: 'start', account: ACCOUNT, createdAt: T },
  });
  assert.deepEqual(legacyCommand.command, { id: 3, action: 'start', account: ACCOUNT, accounts: [ACCOUNT], createdAt: T });

  const bad = restoreBridgeState({ seq: -1, seenAt: 'x', state: 'aneh', pid: 0, logs: 'x', command: { id: 0 } });
  assert.equal(bad.seq, 0);
  assert.equal(bad.seenAt, 0);
  assert.equal(bad.state, 'idle');
  assert.equal(bad.pid, null);
  assert.deepEqual(bad.logs, []);
  assert.equal(bad.command, null);
  assert.deepEqual(restoreBridgeState(null), initialBridgeState());
});

test('status view mengikuti state yang dipoll', () => {
  const state = initialBridgeState();
  pollBridge(state, {
    state: 'error',
    account: ACCOUNT,
    startedAt: '2026-12-19T10:00:00.000Z',
    exitCode: 1,
    lastError: 'keluar',
    logs: ['a'],
  }, T);
  const view = bridgeStatus(state, T + 500);
  assert.equal(view.online, true);
  assert.equal(view.bridge.updatedAt, T);
  assert.equal(view.bridge.state, 'error');
  assert.equal(view.bridge.exitCode, 1);
  assert.equal(view.bridge.lastError, 'keluar');
  assert.deepEqual(view.bridge.logs, ['a']);
  view.bridge.logs.push('mutasi');
  assert.deepEqual(state.logs, ['a']);
});

test('status view menyalin daftar akun', () => {
  const state = initialBridgeState();
  pollBridge(state, { state: 'running', account: ACCOUNT, accounts: [ACCOUNT, 'akun_b'] }, T);
  const view = bridgeStatus(state, T + 1);
  assert.deepEqual(view.bridge.accounts, [ACCOUNT, 'akun_b']);
  view.bridge.accounts.push('diubah');
  assert.deepEqual(state.accounts, [ACCOUNT, 'akun_b']);
});
