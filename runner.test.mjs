// Self-check runner: node --test runner.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { parseTarget, canTakeFollow, classifyFailure, journalLine, parseJournalRecords, parseWatchCycles, logFileName, oldLogsToDelete } from './runner.mjs';

test('profil Instagram dikenali', () => {
  assert.deepEqual(parseTarget('https://www.instagram.com/hujansegerareda/'), { type: 'profile', target: 'hujansegerareda' });
  assert.deepEqual(parseTarget('https://instagram.com/realmaceng'), { type: 'profile', target: 'realmaceng' });
});

test('post Instagram dikenali', () => {
  assert.deepEqual(parseTarget('https://www.instagram.com/p/Cabc123/'), { type: 'post', target: 'Cabc123' });
  assert.deepEqual(parseTarget('https://www.instagram.com/reel/XyZ_9/'), { type: 'post', target: 'XyZ_9' });
});

test('domain lain dan URL rusak ditolak', () => {
  assert.equal(parseTarget('https://evil.example/instagram.com/p/x'), null);
  assert.equal(parseTarget('https://instagram.com.evil.example/p/x'), null);
  assert.equal(parseTarget('bukan url'), null);
  assert.equal(parseTarget('https://www.instagram.com/'), null);
});

test('post tanpa shortcode dan segmen khusus Instagram ditolak', () => {
  // Dulu /p/ menghasilkan {type:'post', target:undefined} sehingga doLike
  // membuka /p/undefined/.
  assert.equal(parseTarget('https://www.instagram.com/p/'), null);
  assert.equal(parseTarget('https://www.instagram.com/reel/'), null);
  assert.equal(parseTarget('https://www.instagram.com/tv/'), null);
  // Segmen khusus bukan username profil.
  assert.equal(parseTarget('https://www.instagram.com/explore/'), null);
  assert.equal(parseTarget('https://www.instagram.com/accounts/login/'), null);
  assert.equal(parseTarget('https://www.instagram.com/stories/hujansegerareda/123456/'), null);
  assert.equal(parseTarget('https://www.instagram.com/reels/'), null);
});

test('aksi harus cocok dengan tipe target', async () => {
  const { actionFitsTarget } = await import('./runner.mjs');
  assert.equal(actionFitsTarget('follow', { type: 'profile', target: 'x' }), null);
  assert.equal(actionFitsTarget('like', { type: 'post', target: 'abc' }), null);
  assert.match(actionFitsTarget('follow', { type: 'post', target: 'abc' }), /bukan profil/);
  assert.match(actionFitsTarget('like', { type: 'profile', target: 'x' }), /bukan post/);
  assert.match(actionFitsTarget('comment', { type: 'post', target: 'abc' }), /tidak didukung/);
  assert.match(actionFitsTarget('follow', null), /tidak dikenali/);
});

test('hasil /report dibaca sesuai kontrak server', async () => {
  const { readReportResult } = await import('./runner.mjs');
  // Bentuk nyata saat diterima.
  assert.deepEqual(readReportResult({ ok: true, settled: 1, results: [{ order_id: 1, account: 'a', ok: true, status: 'done' }] }),
    { ok: true, status: 'done', error: null });
  // Bentuk nyata saat ditolak: tanpa field ok.
  assert.deepEqual(readReportResult({ ok: true, settled: 0, results: [{ order_id: 1, account: 'a', error: 'order_not_taken' }] }),
    { ok: false, status: 'done', error: 'order_not_taken' });
  // Respons kosong atau rusak tidak boleh dianggap sukses.
  assert.equal(readReportResult({}).ok, false);
  assert.equal(readReportResult(null).ok, false);
  assert.equal(readReportResult({ results: [] }).ok, false);
});

test('follow hanya untuk akun yang sudah terkonfirmasi', () => {
  assert.equal(canTakeFollow({ state: 'confirmed' }), true);
  for (const state of ['none', 'waiting', 'checking', 'failed']) {
    assert.equal(canTakeFollow({ state }), false, state);
  }
  assert.equal(canTakeFollow(null), false);
  assert.equal(canTakeFollow(undefined), false);
});

test('klasifikasi kegagalan Instagram', () => {
  // Sesi mati menang paling awal, dari URL login maupun form login.
  assert.equal(classifyFailure({ url: 'https://www.instagram.com/accounts/login/?next=%2Faku%2F', bodyText: '', hasLoginForm: false, hasChallengeText: false }), 'session_expired');
  assert.equal(classifyFailure({ url: 'https://www.instagram.com/aku/', bodyText: '', hasLoginForm: true, hasChallengeText: false }), 'session_expired');
  assert.equal(classifyFailure({ url: 'https://www.instagram.com/accounts/emailsignup/', bodyText: '', hasLoginForm: false, hasChallengeText: false }), 'session_expired');
  // Checkpoint dari URL challenge maupun teks peringatan di halaman.
  assert.equal(classifyFailure({ url: 'https://www.instagram.com/challenge/123/', bodyText: '', hasLoginForm: false, hasChallengeText: false }), 'checkpoint');
  assert.equal(classifyFailure({ url: 'https://www.instagram.com/aku/', bodyText: 'We detected suspicious activity. Please verify your identity.', hasLoginForm: false, hasChallengeText: true }), 'checkpoint');
  // Captcha dan batas laju dibaca dari teks halaman.
  assert.equal(classifyFailure({ url: 'https://www.instagram.com/aku/', bodyText: 'Please solve the captcha to continue', hasLoginForm: false, hasChallengeText: false }), 'captcha');
  assert.equal(classifyFailure({ url: 'https://www.instagram.com/aku/', bodyText: 'Action blocked. Try again later.', hasLoginForm: false, hasChallengeText: false }), 'rate_limited');
  // Halaman biasa tanpa tanda di atas jatuh ke unknown: caller yang memetakannya
  // ke private_or_missing bila tombol memang tidak ditemukan.
  assert.equal(classifyFailure({ url: 'https://www.instagram.com/aku/', bodyText: 'Profil publik biasa', hasLoginForm: false, hasChallengeText: false }), 'unknown');
  assert.equal(classifyFailure({}), 'unknown');
});

test('jurnal roundtrip dan baris rusak dilewati', () => {
  const pertama = { ts: '2026-01-01T00:00:00.000Z', order_id: 7, account: 'aku', action: 'follow', target: 'target', target_type: 'profile', state: 'executed' };
  const kedua = { ts: '2026-01-01T00:00:05.000Z', order_id: 7, account: 'aku', state: 'reported', status: 'done' };
  assert.equal(journalLine(pertama), JSON.stringify(pertama) + '\n');
  assert.deepEqual(parseJournalRecords(journalLine(pertama) + journalLine(kedua)), [pertama, kedua]);
  // Baris rusak dan kosong dilewati, record valid tetap terbaca.
  assert.deepEqual(parseJournalRecords(`${journalLine(pertama)}bukan json {\n\n   \n${journalLine(kedua)}`), [pertama, kedua]);
});

test('jurnal kosong menghasilkan daftar kosong', () => {
  assert.deepEqual(parseJournalRecords(''), []);
  assert.deepEqual(parseJournalRecords('\n\n'), []);
  assert.deepEqual(parseJournalRecords('   \n  '), []);
});

test('backoff tumbuh eksponensial dan berhenti di batas', async () => {
  const { nextBackoff } = await import('./runner.mjs');
  assert.equal(nextBackoff(1, 90000, 600000), 90000);
  assert.equal(nextBackoff(2, 90000, 600000), 180000);
  assert.equal(nextBackoff(3, 90000, 600000), 360000);
  assert.equal(nextBackoff(4, 90000, 600000), 600000); // cap
  assert.equal(nextBackoff(9, 90000, 600000), 600000);
  assert.equal(nextBackoff(0, 90000, 600000), 90000); // dijepit ke 1
});

test('putaran watch: 0 tanpa batas, nilai aneh kembali ke 20', () => {
  assert.equal(parseWatchCycles(0), Infinity);
  assert.equal(parseWatchCycles('0'), Infinity);
  assert.equal(parseWatchCycles(5), 5);
  assert.equal(parseWatchCycles('7'), 7);
  // Tidak diisi sama sekali dan isian rusak sama sama jatuh ke jumlah aman.
  assert.equal(parseWatchCycles(undefined), 20);
  assert.equal(parseWatchCycles('abc'), 20);
  assert.equal(parseWatchCycles(-3), 20);
});

test('nama berkas log run memakai waktu lokal berformat padat', () => {
  // Bug yang dicegah: bulan 0-based bocor ke nama berkas tanpa +1.
  const d = new Date(2026, 0, 5, 7, 8, 9);
  assert.equal(logFileName(d), 'run-20260105-070809.log');
  assert.equal(logFileName(new Date(2026, 11, 31, 23, 59, 59)), 'run-20261231-235959.log');
});

test('rotasi log hanya menghapus run lama sesuai urutan nama', () => {
  const names = ['run-20260101-000000.log', 'run-20260102-000000.log', 'run-20260103-000000.log', 'run-20260104-000000.log', 'notes.txt'];
  // Dua tertua dibuang, berkas asing tidak pernah ikut.
  assert.deepEqual(oldLogsToDelete(names, 2), ['run-20260101-000000.log', 'run-20260102-000000.log']);
  assert.deepEqual(oldLogsToDelete(names, 0), ['run-20260101-000000.log', 'run-20260102-000000.log', 'run-20260103-000000.log', 'run-20260104-000000.log']);
  // Jumlah berkas di bawah batas simpan berarti tidak ada yang dihapus.
  assert.deepEqual(oldLogsToDelete(['run-20260101-000000.log'], 30), []);
  assert.deepEqual(oldLogsToDelete([], 30), []);
  assert.deepEqual(oldLogsToDelete(['notes.txt', 'run-x.log'], 0), []);
});
