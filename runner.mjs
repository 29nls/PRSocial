// Runner lokal PR.SOCIAL: ambil order, lakukan follow/like di Instagram lewat browser
// yang sudah login (profil persisten), lalu laporkan ke dashboard.
//
// Peringatan: aksi otomatis di Instagram melanggar Terms of Service mereka. Akun bisa
// dibatasi, kena checkpoint, atau banned permanen. PR.SOCIAL juga bisa menganggap reward
// tidak sah. Semua risiko ada di pemilik akun.
//
// Jalankan: npm run runner
// Login sekali: npm run runner -- --login   (buka jendela, login Instagram, lalu tutup)
//
// Butuh: playwright-core + Chromium Playwright di ~/.cache/ms-playwright.
// Key dibaca dari .env (PRSOCIAL_API_KEY), tidak pernah dicetak.

import { chromium, request } from 'playwright-core';
import { appendFileSync, existsSync, mkdirSync, readFileSync, readlinkSync, readdirSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

const DASHBOARD = process.env.PRSOCIAL_DASHBOARD || 'https://prsocial-dashboard.maceng.workers.dev';
const PROFILE_DIR = process.env.PRSOCIAL_PROFILE || join(homedir(), '.prsocial-ig-profile');
// Jurnal lokal: aksi yang sudah dieksekusi di Instagram dicatat sebelum
// /report, supaya proses yang mati di jeda antar keduanya tidak menghilangkan
// order tanpa bekas.
const JOURNAL_PATH = process.env.PRSOCIAL_JOURNAL || join(homedir(), '.prsocial-journal.jsonl');
const LOGIN_FLAG = process.argv.includes('--login');
const DRY_RUN = process.argv.includes('--dry-run');
const WATCH = process.argv.includes('--watch');
// Login otomatis memakai profil per akun dan kredensial IG_* dari .env, jadi
// tidak memakai PRSOCIAL_PROFILE dan tidak mengambil order.
const AUTO_LOGIN_INDEX = process.argv.indexOf('--auto-login');
const AUTO_LOGIN = AUTO_LOGIN_INDEX !== -1;
const AUTO_LOGIN_ARG = AUTO_LOGIN ? process.argv[AUTO_LOGIN_INDEX + 1] : null;
const AUTO_LOGIN_USER = AUTO_LOGIN_ARG && !AUTO_LOGIN_ARG.startsWith('--') ? AUTO_LOGIN_ARG : null;
const MAX_ORDERS = parseMaxOrders(process.env.PRSOCIAL_MAX_ORDERS);
// Catatan per run: terminal bisa ditutup, tapi jejak run tetap perlu dibaca
// sesudahnya. Semua baris log() ikut ditulis ke berkas di direktori ini.
const LOG_DIR = process.env.PRSOCIAL_LOG_DIR || join(homedir(), '.prsocial-logs');
const WATCH_CYCLES = parseWatchCycles(process.env.PRSOCIAL_WATCH_CYCLES);
// Pengali jeda antar-order. Delay layanan 15 dtk jadi 30 dtk; jitter menghindari
// pola klik yang terlalu seragam. Ini pacing sopan, bukan teknik evasion.
const DELAY_MULT = envNumber('PRSOCIAL_DELAY_MULT', 2);
const JITTER_MS = envNumber('PRSOCIAL_JITTER_MS', 8000);
// Run otomatis default headless: lebih stabil di X11 tanpa GPU. --login tetap headed.
const HEADLESS = process.env.PRSOCIAL_HEADLESS !== '0';

// Playwright menyimpan Chromium di bawah chromium-<revisi> dengan dua tata
// letak yang pernah dipakai: chrome-linux64/chrome dan chrome-linux/chrome.
// Direktori chromium_headless_shell-* sengaja diabaikan; urutan revisi
// numerik menurun supaya versi terbaru dipilih lebih dulu.
export function pickChromeBinary(root, dirNames, exists) {
  const revision = (d) => Number(String(d).slice('chromium-'.length)) || 0;
  const dirs = (dirNames || [])
    .filter((d) => typeof d === 'string' && d.startsWith('chromium-'))
    .sort((a, b) => revision(b) - revision(a) || b.localeCompare(a));
  for (const dir of dirs) {
    for (const layout of ['chrome-linux64', 'chrome-linux']) {
      const candidate = join(root, dir, layout, 'chrome');
      if (exists(candidate)) return candidate;
    }
  }
  return null;
}

function findChrome() {
  if (process.env.CHROME_PATH) return process.env.CHROME_PATH;
  const root = join(homedir(), '.cache', 'ms-playwright');
  if (!existsSync(root)) return null;
  return pickChromeBinary(root, readdirSync(root), existsSync);
}

function loadKey() {
  if (process.env.PRSOCIAL_API_KEY) return process.env.PRSOCIAL_API_KEY.trim();
  const envPath = join(process.cwd(), '.env');
  if (!existsSync(envPath)) return '';
  const match = readFileSync(envPath, 'utf8').match(/^PRSOCIAL_API_KEY=(.*)$/m);
  return match ? match[1].trim() : '';
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const jittered = (ms) => ms + Math.random() * JITTER_MS;
// Jeda pendek setelah follow/like terkirim, sebelum browser ditutup dan
// proses berikutnya berjalan. Memberi waktu Instagram mencatat aksi dan
// menghindari dua aksi beruntun tanpa jeda.
function postActionPause() {
  return sleep(1000 + Math.random() * 1000);
}

// Angka env yang pasti masuk akal. NaN, non-finite, nol, dan negatif kembali ke
// default tercatat: Number('abc') yang dulu lolos membuat MAX_ORDERS tanpa batas
// dan sleep(NaN) menghapus jeda antar-order. `integer` dipakai batas order
// supaya 4.7 tidak menjadi 4.7 order, dan hasilnya tidak pernah tanpa batas.
export function parseEnvNumber(raw, fallback, opts = {}) {
  const n = Number(raw);
  const rejected = raw === undefined || raw === null || String(raw).trim() === ''
    || !Number.isFinite(n) || n <= 0;
  const value = rejected ? fallback : (opts.integer ? Math.floor(n) : n);
  return { value, rejected };
}

function envNumber(name, fallback, opts) {
  const parsed = parseEnvNumber(process.env[name], fallback, opts);
  if (parsed.rejected && process.env[name] !== undefined) {
    log(`Env ${name}=${JSON.stringify(process.env[name])} ditolak, pakai default ${fallback}.`);
  }
  return parsed.value;
}

// Jumlah putaran --watch. 0 berarti tanpa batas: satu putaran penuh bisa butuh
// menit, jadi jumlah tetap selalu kehabisan sebelum order langka datang. Nilai
// aneh kembali ke 20, bukan Infinity, supaya salah ketik env tidak diam diam
// membuat proses hidup selamanya.
export function parseWatchCycles(raw) {
  // 0 tetap berarti tanpa batas: satu-satunya nilai yang sengaja mematikan
  // batas putaran, jadi diperiksa sebelum parser umum menolaknya sebagai nol.
  if (Number(raw) === 0) return Infinity;
  return parseEnvNumber(raw, 20, { integer: true }).value;
}

// Batas order per run: 0 berarti tanpa batas. String kosong tetap ditolak
// sebagai default 25, bukan dibaca Number('') === 0.
export function parseMaxOrders(raw) {
  if (raw !== undefined && raw !== null && String(raw).trim() !== '' && Number(raw) === 0) return Infinity;
  return parseEnvNumber(raw, 25, { integer: true }).value;
}

// Satu pintu keputusan sesi mati: sesi, checkpoint, dan captcha menghentikan
// run karena diulang hasilnya sama. Pakai ini di kedua jalur supaya yang satu
// tidak pernah melempar dan yang lain tidak pernah menelan.
export function sessionAbort(code) {
  return ['session_expired', 'checkpoint', 'captcha'].includes(code);
}

// Nama berkas log per run. Detik ikut supaya dua run di menit yang sama tidak
// saling menimpa.
export function logFileName(date) {
  const p = (n) => String(n).padStart(2, '0');
  return `run-${date.getFullYear()}${p(date.getMonth() + 1)}${p(date.getDate())}-${p(date.getHours())}${p(date.getMinutes())}${p(date.getSeconds())}.log`;
}

// Urut nama = urut waktu karena formatnya YYYYMMDD-HHMMSS. Berkas lain di
// direktori yang sama tidak boleh ikut dihapus.
export function oldLogsToDelete(names, keep) {
  const valid = names.filter((name) => /^run-\d{8}-\d{6}\.log$/.test(name)).sort();
  return valid.slice(0, Math.max(0, valid.length - Math.max(0, keep)));
}

let logFile = null;
let logFileFailed = false;

// Berkas log dibuat saat baris pertama, bukan saat modul dimuat: run --login
// dan dry-run juga menulis log, tapi kegagalan disk di situ tidak boleh
// menghentikan apa pun.
function ensureLogFile() {
  if (logFile || logFileFailed) return logFile;
  const path = join(LOG_DIR, logFileName(new Date()));
  try {
    mkdirSync(LOG_DIR, { recursive: true });
    // Kosongkan lebih dulu supaya berkas dari run sebelumnya di detik yang sama
    // tidak tercampur; path baru dipakai bila penulisan perdana berhasil.
    writeFileSync(path, '');
    logFile = path;
    rotateLogs();
  } catch (e) {
    // Satu kegagalan langsung mematikan jalur berkas: disk penuh tidak boleh
    // mengulang galat yang sama untuk setiap baris log.
    logFileFailed = true;
    console.log(`Log file gagal dibuat, lanjut ke stdout saja. (${String(e.message).split('\n')[0]})`);
  }
  if (logFile) console.log(`Log run: ${logFile}`);
  return logFile;
}

// Gagal menghapus satu berkas tidak boleh menahan run: pembersihan ini
// kenyamanan, bukan syarat jalan.
function rotateLogs() {
  try {
    const names = readdirSync(LOG_DIR).filter((name) => /^run-\d{8}-\d{6}\.log$/.test(name));
    for (const name of oldLogsToDelete(names, 30)) unlinkSync(join(LOG_DIR, name));
  } catch { /* abaikan: rotasi bersifat opsional */ }
}

function log(msg) {
  const line = `[${new Date().toLocaleTimeString('id-ID')}] ${msg}`;
  console.log(line);
  const file = ensureLogFile();
  if (!file) return;
  // Stempel ISO di berkas supaya jam lokal terminal tidak menyesatkan saat run
  // dibaca dari mesin lain. Tidak ada fsync: log run tidak boleh memperlambat aksi.
  try {
    appendFileSync(file, `[${new Date().toISOString()}] ${msg}\n`);
  } catch (e) {
    logFile = null;
    logFileFailed = true;
    console.log(`Log file gagal dibuat, lanjut ke stdout saja. (${String(e.message).split('\n')[0]})`);
  }
}

class ApiError extends Error {
  constructor(code, message, retryAfter, data) {
    super(message);
    this.code = code;
    this.retryAfter = retryAfter;
    this.data = data || null;
  }
}

// Panggilan ke dashboard Worker, bukan langsung api.pr.social: upstream memblokir
// klien non-browser (Cloudflare error 1010). Cookie sesi login disimpan di apiCtx.
function clearStaleProfileLock(dir = PROFILE_DIR) {
  try {
    const lockPath = join(dir, 'SingletonLock');
    if (!existsSync(lockPath)) return;
    // Chromium menulis SingletonLock sebagai symlink "hostname-pid", bukan file teks.
    // readFileSync mengikuti symlink dan gagal, jadi baca target symlink-nya.
    let target = '';
    try { target = readlinkSync(lockPath); } catch { target = readFileSync(lockPath, 'utf8'); }
    const pid = Number((target.split('-').pop() || '').trim());
    // Hanya hapus bila pid terbukti mati (ESRCH). EPERM berarti prosesnya
    // hidup (milik user lain), dan pid tak terbaca berarti format kunci tak
    // dikenal: keduanya bisa jadi kunci Chromium yang sedang berjalan.
    let stale = false;
    if (pid > 0) {
      try { process.kill(pid, 0); } catch (e) { stale = e.code === 'ESRCH'; }
    }
    if (stale) {
      for (const name of ['SingletonLock', 'SingletonCookie', 'SingletonSocket']) {
        try { rmSync(join(dir, name), { force: true }); } catch { /* abaikan */ }
      }
    }
  } catch { /* abaikan */ }
}
function makeApi(apiCtx) {
  return async function api(path, opts = {}) {
    const res = await apiCtx.fetch('/api/v1' + path, {
      method: opts.method || 'GET',
      headers: { 'Content-Type': 'application/json' },
      data: opts.body,
      timeout: 30000,
    });
    const text = await res.text();
    let data;
    try {
      data = JSON.parse(text);
    } catch {
      throw new ApiError('not_json', `Dashboard membalas bukan JSON (HTTP ${res.status()})`);
    }
    if (data.error) throw new ApiError(data.error, data.message || data.error, data.retry_after, data);
    return data;
  };
}

// Putuskan apakah aksi layanan cocok dengan target order. Dipakai runner dan test.
export function actionFitsTarget(action, target) {
  if (!target) return 'target tidak dikenali';
  if (action === 'follow') return target.type === 'profile' ? null : 'layanan follow tapi target bukan profil';
  if (action === 'like') return target.type === 'post' ? null : 'layanan like tapi target bukan post';
  return `aksi tidak didukung: ${action}`;
}

// Backoff eksponensial untuk percobaan ke-n (1-based). retry_after server tidak
// dipakai sebagai waktu tunggu karena setiap panggilan memperpanjang flood.
export function nextBackoff(attempt, baseMs, maxMs) {
  const n = Math.max(1, Math.floor(attempt));
  return Math.min(baseMs * 2 ** (n - 1), maxMs);
}

// Baca hasil /report. Server membalas HTTP 200 dengan results[].ok hanya saat
// diterima; saat gagal hanya ada results[].error. Dashboard memakai `if (r.ok)`.
export function readReportResult(rep) {
  const row = (rep && Array.isArray(rep.results) ? rep.results[0] : null) || {};
  return { ok: !!row.ok, status: row.status || 'done', error: row.error || null };
}

// ---------- Jurnal lokal ----------

// Satu record menjadi satu baris JSONL. Murni supaya bisa dites tanpa disk.
export function journalLine(rec) {
  return JSON.stringify(rec) + '\n';
}

// Baris kosong dan rusak dilewati diam diam: jurnal adalah catatan lokal,
// bukan sumber kebenaran untuk run sekarang.
export function parseJournalRecords(text) {
  if (!text) return [];
  const records = [];
  for (const line of String(text).split('\n')) {
    if (!line.trim()) continue;
    try {
      records.push(JSON.parse(line));
    } catch { /* baris rusak, lewati */ }
  }
  return records;
}

// Bentuk record `released` mengikuti record `executed` supaya order yang
// dilepas tetap bisa dilacak ke profil atau post penyebabnya. Tanpa target,
// kedua field dihilangkan seluruhnya, bukan diisi null atau string kosong,
// supaya pemanggil lama tidak menulis field yang tidak berarti. Murni: jam
// hanya dipakai bila pemanggil tidak memberi `ts`, dan tidak menyentuh disk.
export function releaseRecord({ orderId, account, reason, target, targetType, ts = new Date().toISOString() }) {
  const rec = { ts, order_id: orderId, account };
  if (target && targetType) {
    rec.target = target;
    rec.target_type = targetType;
  }
  rec.state = 'released';
  rec.reason = reason;
  return rec;
}

let journalWriteFailed = false;

// Tulis satu baris jurnal. Kegagalan hanya dicatat sekali, supaya disk penuh
// tidak mengulang pesan yang sama untuk setiap order.
function appendJournal(rec) {
  if (journalWriteFailed) return;
  try {
    appendFileSync(JOURNAL_PATH, journalLine(rec));
  } catch (e) {
    journalWriteFailed = true;
    log(`Jurnal gagal ditulis: ${String(e.message).split('\n')[0]}`);
  }
}

// Order yang menggantung: record terakhir per order_id berstatus `executed`.
// Kuncinya order_id saja, bukan akun+order, supaya `reported`/`unreported` yang
// tidak membawa akun tetap menutup order yang dibuka `executed`. `reported`,
// `unreported`, dan `released` semuanya terminal. Murni: tanpa disk dan tanpa jam.
export function danglingOrders(records) {
  const lastByOrder = new Map();
  for (const rec of Array.isArray(records) ? records : []) {
    if (!rec || typeof rec !== 'object' || rec.order_id == null) continue;
    lastByOrder.delete(rec.order_id);
    lastByOrder.set(rec.order_id, rec);
  }
  const pending = [];
  for (const rec of lastByOrder.values()) {
    if (rec.state === 'executed') pending.push(rec.order_id);
  }
  return pending;
}

// Record `executed` satu-satunya pintu: jalur single dan batch tidak boleh
// menyimpang. Ditulis sebelum /report supaya proses yang mati di jendela itu
// tetap meninggalkan bekas.
function logExecuted({ orderId, account, action, target }) {
  appendJournal({ ts: new Date().toISOString(), order_id: orderId, account, action, target: target.target, target_type: target.type, state: 'executed' });
}

// Penutup jujur saat /report menyerah: order tetap menggantung di server, tapi
// jurnal tidak lagi menghitungnya sebagai belum terlapor di run berikutnya.
function logUnreported({ orderId, account, code }) {
  const rec = { ts: new Date().toISOString(), order_id: orderId, account, state: 'unreported' };
  if (code) rec.code = code;
  appendJournal(rec);
}

// Peringatan startup untuk order yang dieksekusi tapi tidak pernah terlapor
// atau dilepas, plus pemadatan bila jurnal membengkak. Semua kegagalan baca
// diabaikan: jurnal yang hilang atau rusak tidak boleh mematikan run.
function checkJournalAtStartup() {
  try {
    if (!existsSync(JOURNAL_PATH)) return;
    const text = readFileSync(JOURNAL_PATH, 'utf8');
    if (!text.trim()) return;
    const pending = danglingOrders(parseJournalRecords(text));
    if (pending.length) {
      log(`Jurnal: ${pending.length} order pernah dieksekusi tapi belum terlapor: ${pending.map((id) => `#${id}`).join(', ')}`);
    }
    const lines = text.split('\n').filter((line) => line.trim().length > 0);
    if (lines.length > 2000) {
      const kept = lines.slice(-500);
      writeFileSync(JOURNAL_PATH, kept.join('\n') + '\n');
      log(`Jurnal dipadatkan dari ${lines.length} baris menjadi ${kept.length} baris terakhir.`);
    }
  } catch { /* abaikan: jurnal hanya catatan lokal, bukan penentu run */ }
}

// ---------- Konfirmasi Instagram ----------

// `failed` berarti langkah konfirmasi belum selesai, bukan akun yang belum
// pernah bekerja: akun bisa `failed` walau sudah menyelesaikan task (terukur
// pada `realmaceng`, `tasks_completed: 4` dengan `last_task_at` terisi).

// Status konfirmasi satu akun. Server membalas accounts[]; ambil yang cocok.
async function readConfirm(api, username) {
  const d = await api(`/accounts/confirm?usernames=${encodeURIComponent(username)}`);
  return (d.accounts || []).find((a) => a.username.toLowerCase() === username.toLowerCase()) || null;
}

// Jendela like pada post konfirmasi. Urutan terukur 2026-12-15/16: beberapa
// menit setelah `until` lewat akun masih `waiting`, jadi keputusan "masih boleh
// like" harus dibuat di runner; kemudian server sendiri memindahkan akun itu ke
// `failed` (`how: "like_task"`, `post_url` dan `until` dikosongkan). Murni:
// jam hanya dibaca dari `now`, tidak ada Date.now di dalam.
//   valid   : state bukan waiting, atau `until` terurai dan masih di depan.
//   expired : `until` terurai tapi sudah lewat, atau tidak terurai. Tanggal
//             rusak sengaja dianggap lewat: arah aman adalah mencoba segarkan
//             sekali, bukan me-like post yang mungkin sudah mati.
//   missing : `until` tidak diisi sama sekali, jadi belum ada jendela terbaca.
//             Keduanya bukan `valid`, jadi like tidak dikirim.
export function confirmWindowState({ state, until, now }) {
  if (state === 'confirmed' || state === 'checking') return 'valid';
  if (until === undefined || until === null || String(until).trim() === '') return 'missing';
  const at = Date.parse(until);
  if (Number.isNaN(at)) return 'expired';
  return at > now ? 'valid' : 'expired';
}

// Kirim permintaan post konfirmasi sekali dan kembalikan baris akun terbaru.
// `confirm_unavailable` berarti server belum punya post: catat lalu lanjut,
// jangan melempar, supaya akun tetap menunggu order like pertama sebagai ujian.
async function requestConfirmPost(api, username) {
  try {
    const d = await api(`/accounts/confirm?post=1&usernames=${encodeURIComponent(username)}`);
    return (d.accounts || []).find((a) => a.username.toLowerCase() === username.toLowerCase()) || null;
  } catch (e) {
    if (e.code !== 'confirm_unavailable') {
      log(`Minta post konfirmasi @${username} gagal: ${e.code || ''} ${e.message}`);
    } else {
      log(`Post konfirmasi @${username} belum tersedia dari server (confirm_unavailable).`);
    }
    return null;
  }
}

// Akun pemilik order, bukan akun pertama di daftar. Mode batch dulu memakai
// `workable[0]`, akun sembarang: promosi konfirmasi bisa jatuh ke akun yang
// tidak mengerjakan order. Pencocokan huruf besar kecil diabaikan seperti pada
// cek akun di jalur order. Null berarti order ini tidak punya akun yang boleh
// dipromosikan di proses ini; memanggil pemanggil dengan objek lain lebih buruk
// daripada tidak mempromosikan apa pun. Murni: tanpa jaringan dan tanpa log.
export function settledAccountFor(accounts, username) {
  if (!Array.isArray(accounts) || typeof username !== 'string' || !username) return null;
  const wanted = username.toLowerCase();
  return accounts.find((a) => a && typeof a.username === 'string' && a.username.toLowerCase() === wanted) || null;
}

// Follow hanya untuk akun yang sudah terkonfirmasi. Like pertama adalah ujiannya.
export function canTakeFollow(confirm) {
  return !!confirm && confirm.state === 'confirmed';
}

// Server memeriksa like pertama beberapa menit setelah dilaporkan. Selama state
// checking akun tidak diberi order lain, jadi tunggu sampai ada keputusan.
async function waitConfirmSettled(api, username, tries = 20, delayMs = 30000) {
  let last = null;
  for (let i = 0; i < tries; i++) {
    try {
      last = await readConfirm(api, username);
    } catch (e) {
      log(`Cek konfirmasi @${username} gagal: ${e.code || ''} ${e.message}`);
    }
    if (last && (last.state === 'confirmed' || last.state === 'failed')) return last;
    if (i < tries - 1) await sleep(delayMs);
  }
  return last;
}

// Post konfirmasi yang sudah di-like proses ini, supaya putaran --watch
// berikutnya tidak me-like post yang sama berulang kali.
const likedConfirmPosts = new Set();

// Anggaran segarkan jendela konfirmasi: satu per akun per proses. Disimpan
// terpisah dari likedConfirmPosts karena set itu hanya menandai post yang sudah
// di-like, sedangkan anggaran ini harus tetap terpakai walau like-nya gagal
// atau browser mati sebelum like dikirim. Tidak pernah di-reset di proses ini.
export const confirmRefreshUsed = new Map();

// Boleh disegarkan hanya bila state `waiting`, jendelanya sudah lewat atau
// kosong, dan anggaran proses ini belum dipakai. `confirmed`/`checking` tidak
// pernah disegarkan, dan jendela yang masih valid tidak pernah disegarkan.
export function shouldRefreshConfirm(info, state, alreadyUsed) {
  if (alreadyUsed) return false;
  if (!info || info.state !== 'waiting') return false;
  return state === 'expired' || state === 'missing';
}

// Kerjakan bagian konfirmasi yang tidak butuh order: tunggu pemeriksaan like
// atau like post pemberian server. Kalau server tidak punya post, akun tetap
// menunggu order like pertama sebagai ujian.
export async function settleConfirm({ api, browser, username, now = () => Date.now() }) {
  let info = await readConfirm(api, username);
  if (!info) return null;
  const key = String(username).toLowerCase();
  // Saat tidak ada order like, dokumen PR.SOCIAL menyuruh meminta post
  // konfirmasi dengan post=1. confirm_unavailable berarti server belum punya post.
  if (info.state === 'none' || info.state === 'failed') {
    const row = await requestConfirmPost(api, username);
    if (row) info = row;
  }
  if (info.state === 'checking') {
    const waitMs = (info.retry_after ? info.retry_after * 1000 : 60000) + 3000;
    log(`@${username} sedang diperiksa server. Tunggu ${Math.round(waitMs / 1000)} dtk.`);
    await sleep(waitMs);
    info = await readConfirm(api, username);
  }
  // Jendela yang sudah lewat disegarkan sekali per proses, lalu like langsung
  // dicoba di pemanggilan yang sama. Jendela baru yang dibuka tanpa like akan
  // hangus 30 menit kemudian dan akun tertahan `waiting` lagi, jadi segarkan
  // tanpa niat like hanya membuang jatah server.
  let windowState = info ? confirmWindowState({ state: info.state, until: info.until, now: now() }) : 'missing';
  if (shouldRefreshConfirm(info, windowState, confirmRefreshUsed.has(key))) {
    // Anggaran dipakai SEBELUM request: kalau like nanti gagal, browser mati,
    // atau server membalas jendela yang lewat lagi, proses ini tidak mencoba
    // segarkan kedua kalinya.
    confirmRefreshUsed.set(key, Date.now());
    log(`Jendela konfirmasi @${username} sudah lewat (${info.until || 'tanpa until'}). Minta post baru sekali.`);
    const row = await requestConfirmPost(api, username);
    if (row) info = row;
    if (info && info.state === 'waiting' && info.post_url) {
      windowState = confirmWindowState({ state: info.state, until: info.until, now: now() });
      if (windowState === 'valid') {
        log(`@${username} dapat jendela konfirmasi baru sampai ${info.until || 'tanpa batas'}.`);
      } else {
        log(`Segarkan konfirmasi @${username} gagal: server masih memberi jendela lewat (${info.until || 'tanpa until'}). Like dilewati.`);
      }
    } else {
      windowState = 'missing';
      log(`Segarkan konfirmasi @${username} gagal: server belum memberi post jendela baru. Like dilewati.`);
    }
  } else if (info && info.state === 'waiting' && windowState === 'expired') {
    log(`Post konfirmasi @${username} sudah lewat batas waktu (${info.until}). Anggaran segarkan proses ini sudah dipakai, like dilewati.`);
  }
  // Like hanya untuk jendela yang masih valid. Jendela lewat, kosong, atau
  // hasil segarkan yang tidak terpakai tidak boleh memicu klik apa pun.
  if (info && info.state === 'waiting' && info.post_url && windowState === 'valid' && !likedConfirmPosts.has(info.post_url)) {
    const target = parseTarget(info.post_url);
    if (!target || target.type !== 'post') {
      log(`Post konfirmasi @${username} tidak dikenali (${info.post_url}).`);
    } else {
      log(`@${username} dapat post konfirmasi: like ${info.post_url}${info.until ? ` sebelum ${info.until}` : ''}.`);
      let page;
      try {
        page = await browser.open();
      } catch (e) {
        // Halaman gagal dibuka sebelum like: jendela ini terpakai jatah segarkan
        // dan tidak akan disegarkan lagi di proses ini. Catat supaya terlihat.
        log(`Jendela konfirmasi @${username} terbuka tetapi tidak terpakai: browser gagal dibuka (${String(e.message).split('\n')[0]}).`);
        return info;
      }
      let r;
      try {
        r = await doLike(page, target.target);
      } finally {
        await browser.close();
      }
      if (r.ok || r.already) likedConfirmPosts.add(info.post_url);
      if (r.ok) {
        log(`Like post konfirmasi @${username} terkirim.`);
        info = (await waitConfirmSettled(api, username, 6, 30000)) || info;
      } else {
        log(`Like post konfirmasi @${username} ${r.already ? 'sudah ada' : 'gagal'}: ${r.note}.`);
      }
    }
  }
  return info;
}

// ---------- Aksi Instagram ----------

// URL PR.SOCIAL menunjuk ke profil/post Instagram. Kembalikan {type, target}.
export function parseTarget(url) {
  // Baris server yang rusak bisa mengirim undefined, angka, atau string kosong.
  // Tolak di depan supaya pemanggil selalu mendapat null, bukan lemparan, dan
  // nilai coercible (array, objek) tidak lolos jadi target palsu.
  if (typeof url !== 'string' || !url.trim()) return null;
  let u;
  try {
    u = new URL(url);
  } catch {
    return null;
  }
  const host = u.hostname.replace(/^www\./, '');
  if (host !== 'instagram.com') return null;
  const parts = u.pathname.split('/').filter(Boolean);
  if (!parts.length) return null;
  // Post juga tampil dengan awalan username: /<username>/p/<shortcode>/ (bentuk
  // tautan grid profil yang terukur di halaman hidup). Dulu bentuk itu terbaca
  // sebagai profil, sehingga order like dijalankan sebagai follow. Segmen post
  // dikenali di posisi mana pun; shortcode wajib ada, jadi /p/ tanpa shortcode
  // tetap bukan post dan doLike tidak membuka /p/undefined/.
  const postAt = parts.findIndex((seg) => seg === 'p' || seg === 'reel' || seg === 'tv');
  if (postAt !== -1) {
    const code = parts[postAt + 1];
    return code ? { type: 'post', target: code } : null;
  }
  // Segmen khusus Instagram bukan username (daftar sama seperti di
  // loggedInUsername, ditambah stories).
  if (['explore', 'reels', 'popular', 'direct', 'accounts', 'stories'].includes(parts[0])) return null;
  return { type: 'profile', target: parts[0] };
}

// Username Instagram yang sedang login di profil ini. Penting: aksi harus
// dikerjakan akun yang sama dengan account pada order, kalau tidak reward hangus.
async function loggedInUsername(page) {
  await page.goto('https://www.instagram.com/accounts/edit/', { waitUntil: 'domcontentloaded', timeout: 60000 });
  await sleep(5000);
  if (page.url().includes('/accounts/login')) return null;
  return page.evaluate(() => {
    const link = [...document.querySelectorAll('a[href^="/"]')]
      .map((a) => a.getAttribute('href'))
      .find((h) => h && h.split('/').filter(Boolean).length === 1 && !['reels', 'explore', 'popular', 'direct', 'accounts', 'stories'].includes(h.split('/').filter(Boolean)[0]));
    return link ? link.split('/').filter(Boolean)[0] : null;
  });
}

// Pemeriksa DOM sesi yang sama dipakai ensureLoggedIn dan polling login
// otomatis. Tanpa navigasi supaya halaman verifikasi yang sedang diisi manusia
// tidak ditimpa.
async function sessionUiPresent(page) {
  return page.evaluate(() => {
    if (location.pathname.startsWith('/accounts/login')) return false;
    return !!document.querySelector('svg[aria-label="Home"], a[href="/explore/"], [aria-label="Profile"]');
  });
}

async function ensureLoggedIn(page) {
  await page.goto('https://www.instagram.com/', { waitUntil: 'domcontentloaded', timeout: 60000 });
  await sleep(2500);
  return sessionUiPresent(page);
}

// Field form login yang dipakai Instagram. Markup produksi hari ini memakai
// `email` dan `pass` (terukur pada percobaan login yang mendarat di
// /auth_platform/recaptcha/), sedangkan markup lama memakai `username` dan
// `password`. Daftar ini satu-satunya tempat menambah nama field: penambahannya
// cukup satu string, bukan cabang baru di pengumpul bukti.
export const LOGIN_FORM_SELECTORS = [
  'input[name="username"]',
  'input[name="email"]',
  'input[name="pass"]',
  'input[name="password"]',
  'input[type="password"]',
];

// Klasifikasi kegagalan dari bukti teks halaman. Urutan penting: sesi mati
// menang paling awal, karena tampilannya mirip checkpoint dan captcha.
export function classifyFailure(evidence) {
  const { url = '', bodyText = '', hasLoginForm = false, hasChallengeText = false } = evidence || {};
  const u = String(url || '');
  const body = String(bodyText || '');
  // `/auth_platform/` adalah interstitial setelah submit form login (recaptcha).
  // Body halaman itu kosong karena captcha dirender di dalam iframe atau canvas
  // dan tidak ada input login sama sekali, jadi pengklasifikasi berbasis teks
  // tidak punya apa pun untuk dibaca dan dulu jatuh ke unknown. Akibatnya
  // postActionFailure tidak memasang code dan order dilepas, bukan run berhenti.
  // URL satu-satunya sinyal andal di halaman itu: akun tidak bisa beraksi dan
  // butuh login manual. hasLoginForm tetap sinyal kedua yang berdiri sendiri.
  if (u.includes('/accounts/login') || u.includes('/emailsignup') || u.includes('/auth_platform/') || hasLoginForm) return 'session_expired';
  if (u.includes('/challenge') || hasChallengeText || /suspicious|unusual activity|verify your identity/i.test(body)) return 'checkpoint';
  if (/captcha|recaptcha|hcaptcha/i.test(body)) return 'captcha';
  if (/try again later|temporarily blocked|action blocked/i.test(body)) return 'rate_limited';
  return 'unknown';
}

// Ambil bukti teks halaman saat tombol tidak ditemukan. Gagal baca dibiarkan
// kosong supaya klasifikasinya jatuh ke unknown, bukan mematikan run.
// Halaman hanya melaporkan field login mana yang cocok; keputusan "ini form
// login" tetap di sini dan di classifyFailure.
export async function gatherFailureEvidence(page) {
  let url = '';
  try { url = page.url(); } catch { /* abaikan */ }
  let bodyText = '';
  let hasLoginForm = false;
  try {
    const data = await page.evaluate((selectors) => ({
      bodyText: (document.body ? document.body.innerText || '' : '').slice(0, 4000),
      loginField: selectors.find((sel) => !!document.querySelector(sel)) || '',
    }), LOGIN_FORM_SELECTORS);
    bodyText = (data && data.bodyText) || '';
    hasLoginForm = !!(data && data.loginField);
  } catch { /* abaikan */ }
  return {
    url,
    bodyText,
    hasLoginForm,
    hasChallengeText: /suspicious|unusual activity|verify your identity/i.test(bodyText),
  };
}

// Kegagalan sesudah klik. Sinyal sesi mati, checkpoint, captcha, atau batas
// laju bisa muncul tepat setelah tombol diklik, dan dulu jalur ini melaporkan
// gagal biasa tanpa code: pemeriksa run hanya menghentikan run untuk code itu,
// jadi sesi yang mati tengah klik terus melepas order sampai akun di-rest
// server. Klasifikasinya diambil sekali di sini supaya jalur ini tidak punya
// regex kedua.
export async function postActionFailure(page, note) {
  const classified = classifyFailure(await gatherFailureEvidence(page));
  // Hanya klasifikasi yang jelas yang ikut sebagai code. 'unknown' berarti
  // status aksi memang tidak bisa dipastikan: ordernya dilepas dan run lanjut,
  // jadi hasilnya tetap tanpa code.
  if (classified === 'unknown') return { ok: false, note };
  return { ok: false, note, code: classified };
}

// ---------- Deteksi status follow/like ----------

// Instagram melokalkan label tombolnya, dan akun target di layanan ini banyak
// orang Indonesia. Halaman berbahasa Indonesia menampilkan Ikuti/Mengikuti/
// Diminta dan Suka/Batal suka. Dulu label itu tidak dikenal, tombolnya terbaca
// 'missing', ordernya dilepas sebagai kegagalan tanpa aksi, dan refusal
// menumpuk sampai akun di-rest server. Pencocokan memakai awalan (prefix), bukan sama
// persis, karena textContent tombol ikut memuat nama ikonnya, misalnya
// "FollowingDown chevron icon". Spanyol dan Portugis ikut didaftarkan karena
// tambahannya cuma satu string per label dan halaman bisa tampil dalam bahasa
// apa pun.
export const FOLLOW_LABELS = {
  already: ['following', 'mengikuti', 'siguiendo', 'seguindo'],
  requested: ['requested', 'diminta', 'solicitado'],
  follow: ['follow', 'ikuti', 'seguir'],
};
export const LIKE_LABELS = {
  already: ['unlike', 'batal suka', 'tidak suka', 'ya no me gusta'],
  like: ['like', 'suka', 'me gusta'],
};
// Penanda container, bukan status. Action bar post memuat kontrol komentar dan
// bagikan; baris aksi profil memuat kontrol pesan dan follow. Ketiga daftar ini
// hanya dipakai untuk menemukan container scope, tidak pernah untuk menyatakan
// status follow/like.
export const COMMENT_LABELS = ['comment', 'komentar', 'comentar'];
export const SHARE_LABELS = ['share', 'bagikan', 'compartir', 'compartilhar'];
export const MESSAGE_LABELS = ['message', 'email', 'pesan', 'kirim pesan'];
// Profil publik tertentu tidak menampilkan tombol Message (terukur
// 2026-12-19: Follow selebar baris di samping Similar accounts), jadi
// Similar accounts menjadi penanda kedua yang sah untuk baris aksi profil.
// Profil private tidak punya Message maupun Similar accounts, hanya Follow.
export const SIMILAR_LABELS = ['similar accounts', 'akun serupa', 'cuentas similares', 'contas semelhantes'];
const FOLLOW_ROW_MARKERS = [...MESSAGE_LABELS, ...SIMILAR_LABELS];
// Satu kontrol follow bisa berlabel ikuti/mengikuti/diminta: untuk menemukan
// baris aksi profil, ketiga kelompok itu sama-sama berarti "kontrol follow".
const FOLLOW_ANY = [...FOLLOW_LABELS.already, ...FOLLOW_LABELS.requested, ...FOLLOW_LABELS.follow];

function labelMatch(labels, value) {
  const text = String(value || '').trim().toLowerCase();
  return !!text && labels.some((label) => text.startsWith(label));
}

// Penanda halaman profil, bukan penanda tombol. Dulu scope yang hilang selalu
// memakai satu kode yang sama, padahal penyebabnya bisa tiga hal berbeda dan
// pengelompokan itu menyembunyikan mana yang benar. Daftar kata, bukan cabang,
// supaya varian wording baru cukup ditambah satu string di sini. Hanya kalimat
// gate lengkap yang boleh masuk: bodyText memuat seluruh halaman (bio, caption,
// sidebar), jadi fragmen seperti "private account" atau "follow to see their
// photos" bisa muncul di profil publik dan salah menyebutnya private. Kalau
// kalimat gate tidak dikenali, hasilnya profile_scope_missing, yang aman.
export const PROFILE_PAGE_MARKERS = {
  privateProfile: [
    'this profile is private',
    'this account is private',
  ],
  unavailable: [
    "sorry, this page isn't available",
  ],
};

// Halaman bisa memakai apostrophe tipografis; samakan dulu supaya satu string
// daftar tetap cocok tanpa menduplikasi variannya.
function normalizePageText(value) {
  return String(value || '').toLowerCase().replace(/\u2019/g, "'");
}

// Penanda dari teks body halaman. Murni supaya bisa diuji tanpa browser dan
// supaya keputusan wording tetap di sisi Node, seperti labelMatch.
export function profilePageMarkers(bodyText) {
  const text = normalizePageText(bodyText);
  const has = (group) => PROFILE_PAGE_MARKERS[group].some((phrase) => text.includes(phrase));
  return { privateProfile: has('privateProfile'), unavailable: has('unavailable') };
}

// Status follow dari satu snapshot tombol. Hanya tombol di dalam baris aksi
// profil (container yang memuat kontrol pesan + kontrol follow) yang dihitung.
// Scope-nya bukan <header> karena carousel akun rekomendasi kini berada DI
// DALAM header: pada halaman hidup, header profil @instagram berisi 21 tombol
// termasuk "Similar accounts" dan chevron "Next", jadi satu tombol "Following"
// dari akun rekomendasi bisa membuat profil yang belum di-follow terbaca
// 'already' dan ordernya dilepas tanpa aksi. scopeFound false berarti baris
// aksi tidak ada: tidak ada tombol yang boleh menyatakan status apa pun, dan
// tidak ada fallback ke seluruh halaman. Tanpa itu, tombol Follow pertama di
// halaman (akun rekomendasi) dipakai sebagai dasar aksi, yaitu follow ke akun
// orang lain.
export function followState(snapshot) {
  const buttons = Array.isArray(snapshot && snapshot.buttons) ? snapshot.buttons : [];
  if (snapshot && snapshot.scopeFound === false) return 'missing';
  const stateOf = (b) => {
    if (!b) return null;
    if (labelMatch(FOLLOW_LABELS.already, b.text) || labelMatch(FOLLOW_LABELS.already, b.ariaLabel)) return 'already';
    if (labelMatch(FOLLOW_LABELS.requested, b.text) || labelMatch(FOLLOW_LABELS.requested, b.ariaLabel)) return 'requested';
    if (labelMatch(FOLLOW_LABELS.follow, b.text) || labelMatch(FOLLOW_LABELS.follow, b.ariaLabel)) return 'follow';
    return null;
  };
  // Penanda scope dari kolektor adalah inScope; fixture/snapshot lama memakai
  // inHeader. Keduanya berarti tombol itu ada di dalam container target.
  const inHeader = buttons.filter((b) => b && (b.inHeader === true || b.inScope === true));
  for (const state of ['already', 'requested', 'follow']) {
    if (inHeader.some((b) => stateOf(b) === state)) return state;
  }
  // 'requested' dipetakan ke hasil yang sama seperti 'already' oleh pemanggil:
  // permintaan follow ke akun private bukan follow yang selesai.
  return 'missing';
}

// Kode pelepasan untuk halaman profil yang tidak memberikan status follow.
// Urutannya penting: halaman "tidak tersedia" lebih spesifik daripada penanda
// private, dan snapshot tanpa penanda berarti masalahnya di scope, bukan di
// privasi akun. Murni supaya bisa diuji tanpa browser.
export function followFailureCode(snapshot) {
  const markers = (snapshot && snapshot.markers) || {};
  if (markers.unavailable === true) return 'profile_not_found';
  if (markers.privateProfile === true) return 'profile_private';
  return 'profile_scope_missing';
}

// Satu pintu untuk kode pelepasan: klasifikasi nyata dari classifyFailure
// (sesi mati, checkpoint, captcha, batas laju) selalu menang atas penanda
// halaman. Sesi mati tidak boleh dilaporkan sebagai profil private.
export function actionFailureCode(classified, snapshot) {
  if (classified && classified !== 'unknown') return classified;
  return followFailureCode(snapshot);
}

// Hasil pelepasan untuk status yang sudah final tanpa aksi. Kode dibuat stabil
// supaya jurnal bisa dianalisis tanpa mencocokkan teks note. State lain bukan
// tanggung jawab helper ini: pemanggil hanya meneruskannya untuk already dan
// requested, jadi null membuat pemanggilan yang salah terlihat.
export function earlyFollowOutcome(state) {
  if (state === 'already') {
    return {
      ok: false,
      already: true,
      note: 'sudah follow sebelum order ini, tidak ada aksi',
      code: 'already_following',
    };
  }
  if (state === 'requested') {
    return {
      ok: false,
      already: true,
      note: 'permintaan follow sudah terkirim sebelumnya, tidak ada aksi',
      code: 'follow_requested',
    };
  }
  return null;
}

// Status like dari satu snapshot tombol. Hanya tombol di dalam action bar post
// yang boleh menyatakan status. Scope-nya bukan <article> karena di halaman
// post hidup tidak ada elemen article sama sekali; bar aksinya adalah container
// yang juga memuat kontrol komentar dan bagikan. Di luar bar itu ada tombol
// suka komentar (16x16) yang muncul lebih dulu di DOM, dan dulu salah satunya
// terbaca sebagai status post target sehingga post yang sudah di-like terbaca
// belum, lalu di-unlike. scopeFound false berarti bar tidak ada: statusnya
// 'missing' tanpa fallback ke seluruh halaman, supaya tombol suka komentar
// tidak dijadikan target.
export function likeState(snapshot) {
  const buttons = Array.isArray(snapshot && snapshot.buttons) ? snapshot.buttons : [];
  if (snapshot && snapshot.scopeFound === false) return 'missing';
  const stateOf = (b) => {
    if (!b) return null;
    if (b.pressed === true) return 'already';
    if (labelMatch(LIKE_LABELS.already, b.ariaLabel)) return 'already';
    if (labelMatch(LIKE_LABELS.like, b.ariaLabel)) return 'like';
    return null;
  };
  const inArticle = buttons.filter((b) => b && (b.inArticle === true || b.inScope === true));
  if (inArticle.some((b) => stateOf(b) === 'already')) return 'already';
  if (inArticle.some((b) => stateOf(b) === 'like')) return 'like';
  return 'missing';
}

// Tombol yang benar-benar diklik. Scope-nya sama dengan state di atas, jadi
// urutan DOM tidak lagi menentukan: dulu buttons.find() bisa mengambil tombol
// akun rekomendasi atau tombol suka komentar. Tidak ada fallback ke luar
// scope: kalau tidak ada tombol yang layak di dalam scope, hasilnya null dan
// pemanggil memakai jalur gagal. Tidak bertindak masih bisa diulang, klik ke
// objek yang salah tidak bisa dibatalkan.
export function pickFollow(buttons) {
  const list = Array.isArray(buttons) ? buttons : [];
  // "following".startsWith("follow") berarti label 'follow' saja tidak cukup:
  // tombol profil yang SUDAH di-follow ikut cocok, dan di halaman hidup
  // pickFollow memang sempat mengembalikan "FollowingDown chevron icon" untuk
  // profil yang sudah di-follow. Mengkliknya melepas follow. Penjaga ini ada di
  // sini, bukan hanya di pemanggil, supaya invariant-nya tidak bergantung pada
  // pengecekan state sebelum pick.
  const taken = (value) => labelMatch(FOLLOW_LABELS.already, value) || labelMatch(FOLLOW_LABELS.requested, value);
  const usable = (b) => !!b
    && (labelMatch(FOLLOW_LABELS.follow, b.text) || labelMatch(FOLLOW_LABELS.follow, b.ariaLabel))
    && !taken(b.text) && !taken(b.ariaLabel);
  return list.find((b) => (b.inHeader === true || b.inScope === true) && usable(b)) || null;
}

export function pickLike(buttons) {
  const list = Array.isArray(buttons) ? buttons : [];
  // Tombol yang sudah 'pressed' tidak pernah diklik: mengkliknya justru
  // melepas like.
  const usable = (b) => !!b && b.pressed !== true && labelMatch(LIKE_LABELS.like, b.ariaLabel);
  return list.find((b) => (b.inArticle === true || b.inScope === true) && usable(b)) || null;
}

// Pemilih container scope. Halaman melaporkan kandidat mentah: setiap elemen
// yang memuat minimal dua kontrol, dengan kedalaman DOM dan label apa adanya.
// Yang dipakai adalah kandidat TERDALAM yang memuat satu label dari tiap grup,
// yaitu baris aksi tersempit, bukan seluruh <header> atau <main>. Semua
// keputusan label ada di sini lewat labelMatch, tidak di page.evaluate.
export function pickScope(candidates, groups) {
  const list = Array.isArray(candidates) ? candidates : [];
  const ok = (labels) => groups.every((group) => labels.some((label) => labelMatch(group, label)));
  let best = null;
  for (const c of list) {
    if (!c || !Array.isArray(c.labels) || !ok(c.labels)) continue;
    if (!best || c.depth > best.depth) best = c;
  }
  return best ? best.index : null;
}

// Baris aksi profil: kontrol pesan (Message/Email/Pesan) atau Similar accounts
// berdampingan dengan kontrol follow. Bukan header, karena carousel rekomendasi
// ada di dalamnya. Similar accounts menutup profil publik yang tombol
// Message-nya tidak dirender; profil private tetap tidak punya keduanya.
export function pickFollowScope(candidates) {
  return pickScope(candidates, [FOLLOW_ROW_MARKERS, FOLLOW_ANY]);
}

// Sebagian profil publik hanya merender satu tombol Follow selebar header
// tanpa Message maupun Similar accounts (terukur 2026-12-19 pada
// @_taynaraenelly). Tombol itu sah dipakai bila benar-benar satu-satunya
// kontrol follow lebar di header; carousel rekomendasi punya tombol kecil dan
// tidak lolos syarat lebar. Profil private tetap ditolak oleh markers.
export function pickSingleFollowButton(controls, headerWidth) {
  const list = Array.isArray(controls) ? controls : [];
  const width = Number(headerWidth) || 0;
  if (width <= 0) return null;
  // Following/Requested juga harus ikut dikembalikan supaya followState
  // melaporkan already/requested, bukan scope hilang. pickFollow tetap
  // menolak tombol itu sehingga tidak ada klik.
  const usable = (b) => !!b
    && (labelMatch(FOLLOW_ANY, b.text) || labelMatch(FOLLOW_ANY, b.ariaLabel))
    && Number(b.width) >= width * 0.5 && Number(b.height) >= 36;
  const wide = list.filter(usable);
  return wide.length === 1 ? wide[0] : null;
}

async function collectSingleFollow(page) {
  return page.evaluate(() => {
    const root = document.querySelector('header');
    if (!root) return { headerWidth: 0, controls: [] };
    for (const el of document.querySelectorAll('[data-prsocial-follow]')) el.removeAttribute('data-prsocial-follow');
    const ariaOf = (el) => {
      const own = el.getAttribute('aria-label');
      if (own) return own;
      const svg = el.querySelector('svg[aria-label]');
      return svg ? svg.getAttribute('aria-label') || '' : '';
    };
    const headerWidth = root.getBoundingClientRect().width;
    const nodes = [...root.querySelectorAll('button, div[role="button"]')].slice(0, 200);
    return {
      headerWidth,
      controls: nodes.map((el, index) => {
        el.setAttribute('data-prsocial-follow', String(index));
        const rect = el.getBoundingClientRect();
        return {
          index,
          text: (el.textContent || '').trim(),
          ariaLabel: ariaOf(el).trim(),
          pressed: false,
          inScope: false,
          width: rect.width,
          height: rect.height,
        };
      }),
    };
  });
}

// Action bar post: kontrol suka berdampingan dengan kontrol bagikan. Tombol
// komentar tidak selalu dirender (terukur 2026-12-19 pada post DhCvoKzNZxb),
// jadi Like/Unlike dipakai sebagai penanda yang selalu ada.
const POST_ACTION_LIKE = [...LIKE_LABELS.like, ...LIKE_LABELS.already];
export function pickLikeScope(candidates) {
  return pickScope(candidates, [POST_ACTION_LIKE, SHARE_LABELS]);
}

// Kolektor kandidat container. Sisi halaman TIDAK memutuskan label apa pun: ia
// hanya mengumpulkan label mentah tiap kontrol beserta leluhurnya, lalu
// pickScope/pickFollowScope/pickLikeScope yang memilih container di sisi Node.
// Dulu aturan trim+lowercase+awalan ditulis ulang di sini, jadi mengubah
// labelMatch di satu sisi diam diam menyimpang dari sisi lain.
async function scanScope(page, { rootSelector, attr }) {
  return page.evaluate(({ rootSelector, attr }) => {
    const ariaOf = (el) => {
      const own = el.getAttribute('aria-label');
      if (own) return own;
      const svg = el.querySelector('svg[aria-label]');
      return svg ? svg.getAttribute('aria-label') || '' : '';
    };
    // Penanda kandidat dari snapshot sebelumnya dibuang supaya indeks yang
    // dipakai tidak menunjuk elemen lama.
    for (const el of document.querySelectorAll(`[${attr}]`)) el.removeAttribute(attr);
    // Teks halaman dibaca di evaluate yang sama dengan kandidat: penanda
    // private/tidak tersedia tidak boleh butuh evaluate atau request kedua, dan
    // kasus header hilang (profil private) tetap membawa teksnya. Dipotong 4000
    // karakter seperti gatherFailureEvidence supaya payload tetap kecil.
    const bodyText = (document.body ? document.body.innerText || '' : '').slice(0, 4000);
    const root = document.querySelector(rootSelector);
    if (!root) return { scopeFound: false, candidates: [], bodyText };
    // Batas 200 kontrol, bukan 40 seperti daftar tombol yang diklik: di halaman
    // post, hati komentar muncul sebelum action bar di DOM, jadi post dengan
    // banyak komentar bisa mendorong bar itu melewati batas 40 dan scope-nya
    // hilang. Terukur di halaman hidup: 13 kontrol di main menghasilkan 24
    // kandidat / 2 KB, 21 kontrol di header menghasilkan 52 kandidat / 3,5 KB.
    const controls = [...root.querySelectorAll('button, div[role="button"]')].slice(0, 200);
    if (!controls.length) return { scopeFound: true, candidates: [], bodyText };
    const map = new Map();
    for (const el of controls) {
      const labels = [(el.textContent || '').trim(), ariaOf(el).trim()].filter(Boolean);
      for (let node = el; node; node = node.parentElement) {
        const info = map.get(node) || { count: 0, labels: new Set() };
        info.count += 1;
        if (info.labels.size < 80) for (const label of labels) info.labels.add(label);
        map.set(node, info);
        if (node === root) break;
      }
    }
    const depthOf = (el) => {
      let d = 0;
      for (let n = el; n; n = n.parentElement) d += 1;
      return d;
    };
    const candidates = [];
    let index = 0;
    for (const [el, info] of map) {
      if (info.count < 2 || !el.isConnected) continue;
      el.setAttribute(attr, String(index));
      candidates.push({ index, depth: depthOf(el), labels: [...info.labels] });
      index += 1;
    }
    return { scopeFound: true, candidates, bodyText };
  }, { rootSelector, attr });
}

// Kolektor tombol di dalam container yang sudah dipilih pickScope. Penanda
// indeks dipasang di sini supaya clickMarked menunjuk elemen yang sama; daftar
// dibatasi 40 elemen supaya penanda tetap kecil.
async function collectIn(page, { containerAttr, containerIndex, attr, readPressed, skipCommentList }) {
  return page.evaluate(({ containerAttr, containerIndex, attr, readPressed, skipCommentList }) => {
    const ariaOf = (el) => {
      const own = el.getAttribute('aria-label');
      if (own) return own;
      const svg = el.querySelector('svg[aria-label]');
      return svg ? svg.getAttribute('aria-label') || '' : '';
    };
    // Penanda snapshot sebelumnya dibuang supaya klik tidak mengenai tombol
    // yang sudah tidak ada di daftar yang baru.
    for (const el of document.querySelectorAll(`[${attr}]`)) el.removeAttribute(attr);
    const container = document.querySelector(`[${containerAttr}="${containerIndex}"]`);
    if (!container) return { scopeFound: false, buttons: [] };
    const nodes = [...container.querySelectorAll('button, div[role="button"]')]
      .filter((el) => !(skipCommentList && el.closest('ul')))
      .slice(0, 40);
    return {
      scopeFound: true,
      buttons: nodes.map((el, index) => {
        el.setAttribute(attr, String(index));
        const pressed = readPressed ? el.closest('[aria-pressed]') : null;
        return {
          index,
          text: (el.textContent || '').trim(),
          ariaLabel: ariaOf(el).trim(),
          // aria-pressed membaca status tekan tanpa bergantung bahasa.
          pressed: !!(pressed && pressed.getAttribute('aria-pressed') === 'true'),
          inScope: true,
        };
      }),
    };
  }, { containerAttr, containerIndex, attr, readPressed, skipCommentList });
}

// Snapshot tombol profil untuk followState. Scope-nya BUKAN seluruh <header>:
// carousel akun rekomendasi sekarang berada di dalam header (terukur pada
// halaman hidup @instagram: 21 tombol di header termasuk "Similar accounts" dan
// "Next"), jadi satu "Following" dari akun rekomendasi bisa membuat profil yang
// belum di-follow terbaca 'already'. Scope-nya baris aksi profil: container
// terdalam yang memuat kontrol pesan dan kontrol follow. Kalau baris itu tidak
// ada, scopeFound false: ordernya dilepas tanpa aksi, bukan klik tombol asal.
export async function readFollowSnapshot(page) {
  const scan = await scanScope(page, { rootSelector: 'header', attr: 'data-prsocial-follow-row' });
  // Penanda dihitung dari teks yang sudah dibaca scanScope, jadi tidak ada
  // evaluate kedua dan tidak ada request tambahan. Profil private justru tidak
  // punya scope, jadi penanda harus tetap ikut di jalur scopeFound false.
  const markers = profilePageMarkers(scan.bodyText);
  if (!scan.scopeFound) return { scopeFound: false, buttons: [], markers };
  const row = pickFollowScope(scan.candidates);
  if (row === null) {
    if (!markers.privateProfile && !markers.unavailable) {
      const single = await collectSingleFollow(page);
      const btn = pickSingleFollowButton(single.controls, single.headerWidth);
      if (btn) return { scopeFound: true, buttons: [{ ...btn, inScope: true }], markers };
    }
    return { scopeFound: false, buttons: [], markers };
  }
  const collected = await collectIn(page, {
    containerAttr: 'data-prsocial-follow-row',
    containerIndex: row,
    attr: 'data-prsocial-follow',
    readPressed: false,
    skipCommentList: false,
  });
  return { ...collected, markers };
}

// Snapshot tombol like untuk likeState. Scope-nya BUKAN <article>: di halaman
// post hidup tidak ada elemen article sama sekali (terukur: articles 0), post
// dan komentar dirender di dalam <main>. Action bar post adalah container yang
// juga memuat kontrol "Comment" dan "Share"; tombol "Like" 16x16 milik
// komentar muncul LEBIH DULU di DOM, jadi scope lebar akan mengklik komentar.
// <ul> tetap dilewati bila daftar komentar dirender dengan elemen itu.
export async function readLikeSnapshot(page) {
  const scan = await scanScope(page, { rootSelector: 'main', attr: 'data-prsocial-like-row' });
  // Penanda yang sama ikut dibawa: post milik akun private bisa dialihkan ke
  // halaman profil, jadi kode like tidak perlu menebak penyebabnya sendiri.
  const markers = profilePageMarkers(scan.bodyText);
  if (!scan.scopeFound) return { scopeFound: false, buttons: [], markers };
  const bar = pickLikeScope(scan.candidates);
  if (bar === null) return { scopeFound: false, buttons: [], markers };
  const collected = await collectIn(page, {
    containerAttr: 'data-prsocial-like-row',
    containerIndex: bar,
    attr: 'data-prsocial-like',
    readPressed: true,
    skipCommentList: true,
  });
  return { ...collected, markers };
}

// ---------- Browser per order ----------

// Klik tombol yang ditandai snapshot terakhir. Penandanya dibuat dari indeks
// daftar mentah kolektor, dan targetnya dipilih di sisi Node dari daftar itu.
// Sebelum klik, teks dan aria-label elemen dibandingkan dengan yang tercatat:
// kecocokan persis berarti elemen itu masih cocok dengan label yang dipilih
// (pemilihannya sudah lewat labelMatch). Kalau DOM bergeser, klik dibatalkan:
// lebih baik gagal daripada follow/like akun atau komentar lain.
async function clickMarked(page, attr, target) {
  return page.evaluate(({ attr, target }) => {
    const el = document.querySelector(`[${attr}="${target.index}"]`);
    if (!el || !el.isConnected) return false;
    const ariaOf = (node) => {
      const own = node.getAttribute('aria-label');
      if (own) return own;
      const svg = node.querySelector('svg[aria-label]');
      return svg ? svg.getAttribute('aria-label') || '' : '';
    };
    if ((el.textContent || '').trim() !== target.text || ariaOf(el).trim() !== target.ariaLabel) return false;
    const btn = el.closest('button, div[role="button"]') || el;
    btn.click();
    return true;
  }, { attr, target });
}

// Muat ulang sekali saat status setelah aksi tidak terbaca. Aksi yang
// sebenarnya berhasil tapi salah dibaca gagal membuat ordernya dilepas dan
// refusal menumpuk. Batasnya satu kali, dan hanya saat halaman tidak
// menunjukkan sinyal gagal apa pun: kalau ada checkpoint, captcha, atau batas
// laju, memuat ulang justru menambah beban akun.
async function rereadAfterAction(page, readState, expected) {
  const classified = classifyFailure(await gatherFailureEvidence(page));
  if (classified !== 'unknown') return { code: classified, state: 'missing' };
  await page.reload({ waitUntil: 'domcontentloaded', timeout: 60000 });
  await sleep(3000);
  let state = await readState();
  for (let i = 0; i < 3 && !expected.includes(state); i++) {
    await sleep(2000);
    state = await readState();
  }
  return { code: classified, state };
}

// Klik tombol Follow bila belum mengikuti. Idempoten: kalau sudah "Following", lewati.
async function doFollow(page, username) {
  await page.goto(`https://www.instagram.com/${username}/`, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await sleep(3000);
  let snapshot = await readFollowSnapshot(page);
  let state = followState(snapshot);
  // Polling singkat: halaman lambat sempat terbaca "missing" padahal tombol
  // belum ter-render. Cek sekali 3 dtk dulu pernah menyebabkan order dilepas.
  for (let i = 0; state === 'missing' && i < 5; i++) {
    await sleep(2000);
    snapshot = await readFollowSnapshot(page);
    state = followState(snapshot);
  }
  // 'requested' diperlakukan seperti 'already': tidak ada aksi yang bisa
  // dilakukan dan ordernya tidak boleh dilaporkan selesai. Kode stabil dari
  // helper supaya kedua status ini tidak jatuh ke jurnal sebagai teks note.
  if (state === 'already' || state === 'requested') {
    return earlyFollowOutcome(state);
  }
  if (state !== 'follow') {
    // Klasifikasi nyata tetap menang; penanda halaman hanya dipakai saat
    // halaman tidak memberi sinyal lain. Ini yang membedakan profil private,
    // halaman tidak tersedia, dan bentuk halaman yang berubah.
    const classified = classifyFailure(await gatherFailureEvidence(page));
    const code = actionFailureCode(classified, snapshot);
    // Catatan mengikuti kode, bukan menebak: profil private dan scope yang
    // hilang adalah dua penyebab berbeda dan tidak boleh terlihat sama di log.
    const note = code === 'profile_private'
      ? 'profil private, follow tidak akan dibayar'
      : code === 'profile_not_found'
        ? 'halaman profil tidak tersedia, akun mungkin dihapus atau berganti nama'
        : snapshot.scopeFound === false
          ? 'baris aksi profil tidak ditemukan, bentuk halaman mungkin berubah: periksa selector Message/Similar accounts/Follow'
          : 'tombol Follow tidak ditemukan di baris aksi profil (halaman mungkin belum termuat)';
    return { ok: false, note, code };
  }

  const target = pickFollow(snapshot.buttons);
  if (!target) {
    return postActionFailure(page, 'tidak ada tombol Follow di baris aksi profil, bentuk halaman mungkin berubah: periksa selector Message/Similar accounts/Follow');
  }
  const clicked = await clickMarked(page, 'data-prsocial-follow', target);
  if (!clicked) return postActionFailure(page, 'klik Follow gagal');
  // Tombol perlu waktu berubah jadi Following/Requested. Polling sampai
  // ~12 dtk supaya follow yang berhasil tidak terbaca gagal lalu dilepas,
  // yang dulu menumpuk refusal sampai akun di-rest server.
  let after = followState(await readFollowSnapshot(page));
  for (let i = 0; after !== 'already' && after !== 'requested' && i < 6; i++) {
    await sleep(2000);
    after = followState(await readFollowSnapshot(page));
  }
  if (after === 'already' || after === 'requested') {
    await postActionPause();
    return { ok: true, note: 'follow terkirim' };
  }
  // Satu muat ulang: follow yang berhasil sering baru terbaca sesudahnya.
  const retry = await rereadAfterAction(page, async () => followState(await readFollowSnapshot(page)), ['already', 'requested']);
  if (retry.state === 'already' || retry.state === 'requested') {
    await postActionPause();
    return { ok: true, note: 'follow terkirim (terbaca setelah muat ulang)' };
  }
  return postActionFailure(page, 'status follow tidak berubah setelah klik');
}

// Like post target. Kalau sudah like, lewati.
async function doLike(page, shortcode) {
  await page.goto(`https://www.instagram.com/p/${shortcode}/`, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await sleep(3000);
  let snapshot = await readLikeSnapshot(page);
  let state = likeState(snapshot);
  for (let i = 0; state === 'missing' && i < 5; i++) {
    await sleep(2000);
    snapshot = await readLikeSnapshot(page);
    state = likeState(snapshot);
  }
  if (state === 'already') return { ok: false, already: true, note: 'sudah like sebelum order ini, tidak ada aksi' };
  if (state !== 'like') {
    const classified = classifyFailure(await gatherFailureEvidence(page));
    const code = actionFailureCode(classified, snapshot);
    // Catatan ikut kode supaya halaman private tidak dilaporkan sebagai bar
    // aksi yang berubah bentuk.
    const note = code === 'profile_private'
      ? 'profil private, post tidak bisa di-like'
      : code === 'profile_not_found'
        ? 'halaman profil tidak tersedia, post tidak bisa di-like'
        : snapshot.scopeFound === false
          ? 'action bar post tidak ditemukan, bentuk halaman mungkin berubah: periksa selector Comment/Share'
          : 'tombol Like tidak ditemukan';
    return { ok: false, note, code };
  }

  const target = pickLike(snapshot.buttons);
  if (!target) {
    return postActionFailure(page, 'tidak ada tombol Like di action bar post, bentuk halaman mungkin berubah: periksa selector Comment/Share');
  }
  const clicked = await clickMarked(page, 'data-prsocial-like', target);
  if (!clicked) return postActionFailure(page, 'klik Like gagal');
  // Ikon bisa berubah ke Unlike agak lambat; polling sampai ~12 dtk.
  let after = likeState(await readLikeSnapshot(page));
  for (let i = 0; after !== 'already' && i < 6; i++) {
    await sleep(2000);
    after = likeState(await readLikeSnapshot(page));
  }
  if (after === 'already') {
    await postActionPause();
    return { ok: true, note: 'like terkirim' };
  }
  // Satu muat ulang: like yang berhasil sering baru terbaca sesudahnya.
  const retry = await rereadAfterAction(page, async () => likeState(await readLikeSnapshot(page)), ['already']);
  if (retry.state === 'already') {
    await postActionPause();
    return { ok: true, note: 'like terkirim (terbaca setelah muat ulang)' };
  }
  return postActionFailure(page, 'status like tidak berubah');
}

// ---------- Browser per order ----------

// Chromium dibuka hanya saat ada aksi, lalu ditutup. Crash satu order tidak
// mematikan seluruh run dan memori tidak menumpuk selama --watch.
function makeBrowser(chromePath) {
  let ctx = null;
  let page = null;

  async function open() {
    if (ctx && page && !page.isClosed()) return page;
    // Halaman konteks lama sudah tertutup (crash): tutup konteksnya dulu.
    // Tanpa ini referensinya tertimpa, proses Chromium lama bocor sambil
    // memegang kunci profil, dan peluncuran baru bisa gagal karenanya.
    await close();
    clearStaleProfileLock();
    log('Membuka browser Instagram...');
    let timer = null;
    let expired = false;
    const launch = chromium.launchPersistentContext(PROFILE_DIR, {
      executablePath: chromePath,
      headless: HEADLESS,
      viewport: { width: 1280, height: 900 },
      args: ['--disable-blink-features=AutomationControlled', '--disable-gpu', '--no-sandbox', '--disable-dev-shm-usage'],
    });
    // Peluncuran yang selesai setelah timeout ditutup segera, supaya tidak
    // bocor sambil memegang kunci profil. Timer dibersihkan di finally:
    // tanpa itu timer 60 dtk yang sudah kalah balapan menahan proses tetap
    // hidup sampai 60 dtk setelah browser terakhir dibuka.
    launch.then((c) => { if (expired) c.close().catch(() => {}); }, () => {});
    try {
      ctx = await Promise.race([
        launch,
        new Promise((_, reject) => { timer = setTimeout(() => { expired = true; reject(new Error('launch browser timeout 60 dtk')); }, 60000); }),
      ]);
    } finally {
      clearTimeout(timer);
    }
    page = ctx.pages()[0] || (await ctx.newPage());
    log('Browser terbuka.');
    return page;
  }

  async function close() {
    const current = ctx;
    ctx = null;
    page = null;
    await current?.close().catch(() => {});
  }

  return { open, close, get context() { return ctx; } };
}

// ---------- Login otomatis ----------

// Kredensial IG dari teks .env. Murni supaya bisa dites tanpa disk dan tanpa
// environment. Null bila salah satu bagian tidak ada atau kosong: lebih baik
// gagal jelas daripada mencoba login dengan password kosong.
export function parseIgCredentials(envText) {
  const text = String(envText || '');
  const usersMatch = text.match(/^IG_USERNAMES=(.*)$/m);
  const passMatch = text.match(/^IG_PASSWORD=(.*)$/m);
  const usernames = [...new Set(
    (usersMatch ? usersMatch[1] : '').split(',').map((s) => s.trim()).filter(Boolean),
  )];
  const password = passMatch ? passMatch[1].trim() : '';
  if (!usernames.length || !password) return null;
  return { usernames, password };
}

// Baca kredensial IG dari .env di cwd, lalu jatuh ke process.env. Password
// tidak pernah dicetak atau dimasukkan ke pesan galat.
function loadIgCredentials() {
  const envPath = join(process.cwd(), '.env');
  if (existsSync(envPath)) {
    const fromFile = parseIgCredentials(readFileSync(envPath, 'utf8'));
    if (fromFile) return fromFile;
  }
  return parseIgCredentials(
    `IG_USERNAMES=${process.env.IG_USERNAMES || ''}\nIG_PASSWORD=${process.env.IG_PASSWORD || ''}`,
  );
}

// Hasil percobaan login dari bukti halaman. Murni supaya bisa dites tanpa
// browser. Urutan penting: captcha dan challenge adalah verifikasi yang tidak
// boleh diulang otomatis, jadi diperiksa sebelum teks kredensial.
export function loginOutcome(evidence) {
  const { url = '', bodyText = '', loggedIn = false } = evidence || {};
  const u = String(url || '');
  const body = String(bodyText || '').toLowerCase().replace(/\u2019/g, "'");
  if (u.includes('/auth_platform/recaptcha') || /captcha|recaptcha|hcaptcha/.test(body)) return 'captcha';
  if (u.includes('/challenge') || /suspicious|unusual activity|verify your identity|confirm it's you/.test(body)) return 'challenge';
  if (/sorry, your password was incorrect|wrong password|couldn't find (?:an|your) account/.test(body)) return 'bad_credentials';
  if (loggedIn && !u.includes('/accounts/login')) return 'logged_in';
  return 'unknown';
}

// Cuplikan teks halaman untuk log hasil unknown: spasi dirapatkan dan newline
// di-escape lewat JSON.stringify supaya satu baris log tetap utuh.
export function sanitizeBodySnippet(bodyText, limit = 240) {
  const clean = String(bodyText || '').replace(/\s+/g, ' ').trim().slice(0, limit);
  return JSON.stringify(clean);
}

// Batas tunggu hasil submit sebelum dianggap unknown. Cukup untuk halaman
// lambat, tetapi tidak membuat proses menggantung bila Instagram diam.
const LOGIN_SUBMIT_WAIT_MS = 30000;

// "Save your login info?" dan "Turn on Notifications" muncul sesudah login
// berhasil dan bisa menutupi pemeriksaan sesi. Klik "Not Now" bila ada.
// [INFERENCE] teks tombol masih berbahasa Inggris.
async function dismissInterstitials(page) {
  try {
    return await page.evaluate(() => {
      const buttons = [...document.querySelectorAll('button, [role="button"]')];
      const target = buttons.find((b) => (b.innerText || b.textContent || '').trim().toLowerCase() === 'not now');
      if (!target) return false;
      target.click();
      return true;
    });
  } catch {
    return false;
  }
}

// Bukti untuk loginOutcome dari halaman saat ini. Sesi diperiksa dari DOM,
// tanpa navigasi, supaya polling tidak menyentuh halaman verifikasi yang
// sedang diisi manusia.
async function readLoginEvidence(page) {
  let url = '';
  try { url = page.url(); } catch { /* abaikan */ }
  let bodyText = '';
  try {
    bodyText = await page.evaluate(() => (document.body ? document.body.innerText || '' : '').slice(0, 4000));
  } catch { /* abaikan */ }
  let loggedIn = false;
  try { loggedIn = await sessionUiPresent(page); } catch { /* abaikan */ }
  return { url, bodyText, loggedIn };
}

async function waitLoginOutcome(page, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  let lastEvidence = null;
  while (Date.now() < deadline) {
    await dismissInterstitials(page);
    const evidence = await readLoginEvidence(page);
    lastEvidence = evidence;
    const outcome = loginOutcome(evidence);
    if (outcome !== 'unknown') return { outcome, evidence };
    await sleep(1500);
  }
  return { outcome: 'unknown', evidence: lastEvidence };
}

async function waitForLoggedIn(page, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    await dismissInterstitials(page);
    const evidence = await readLoginEvidence(page);
    if (loginOutcome(evidence) === 'logged_in') return true;
    await sleep(2000);
  }
  return false;
}

// Jangan pernah biarkan password ikut tercetak lewat pesan galat browser.
function redactSecret(text, secret) {
  const s = String(secret || '');
  const raw = String(text || '');
  return s ? raw.split(s).join('***') : raw;
}

// URL untuk log tanpa query/hash, supaya token atau parameter opaque tidak ikut tercetak.
export function safeUrl(url) {
  try {
    const u = new URL(String(url || ''));
    return `${u.origin}${u.pathname}`;
  } catch {
    return '';
  }
}

// Cari tombol "Log in" yang benar-benar terlihat. Prioritas getByRole, lalu
// div[role="button"]/button dengan teks persis; elemen tersembunyi dilewati.
async function waitVisibleLoginButton(page, timeoutMs = 30000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const selectors = [
      page.getByRole('button', { name: 'Log in', exact: true }),
      page.locator('div[role="button"], button').filter({ hasText: /^Log in$/i }),
    ];
    for (const locator of selectors) {
      let count = 0;
      try { count = await locator.count(); } catch { count = 0; }
      for (let i = 0; i < count; i++) {
        const el = locator.nth(i);
        try {
          if (await el.isVisible()) return el;
        } catch { /* elemen bisa terlepas saat halaman berubah */ }
      }
    }
    await sleep(300);
  }
  return null;
}

// ---------- Solver captcha (NopeCHA Recognition API) ----------

const NOPECHA_BASE = 'https://api.nopecha.com';
const NOPECHA_RECAPTCHA_PATH = '/v1/recognition/recaptcha';
const CAPTCHA_MAX_ROUNDS = 6;
const CAPTCHA_TASK_TIMEOUT_MS = 90000;
const CAPTCHA_POLL_MS = 500;

// Key NopeCHA opsional dari environment atau .env; tidak pernah dicetak.
// Tanpa key, Recognition API memakai bucket IP gratis (100 pengenalan/24 jam).
export function parseNopechaKey(text) {
  const match = String(text || '').match(/^NOPECHA_API_KEY=(.*)$/m);
  return match ? match[1].trim() : '';
}

function loadNopechaKey() {
  if (process.env.NOPECHA_API_KEY !== undefined) return process.env.NOPECHA_API_KEY.trim();
  const envPath = join(process.cwd(), '.env');
  if (!existsSync(envPath)) return '';
  return parseNopechaKey(readFileSync(envPath, 'utf8'));
}

// Solver aktif secara default walau tanpa key; IG_CAPTCHA_SOLVER=0 mematikannya.
export function captchaSolverEnabled(env = process.env) {
  return String(env.IG_CAPTCHA_SOLVER ?? '1') !== '0';
}

// Ukuran grid sesuai nilai `grid` NopeCHA: "3x3" (9 sel) atau "4x4" (16 sel).
export function pickCaptchaGridSize(cells) {
  const n = Array.isArray(cells) ? cells.length : Number(cells) || 0;
  if (n === 9) return '3x3';
  if (n === 16) return '4x4';
  return null;
}

// Body POST /v1/recognition/recaptcha. `imageData` adalah data URI lengkap
// (data:image/png;base64,...) dari satu tangkapan layar grid penuh. `key`
// opsional dan dihilangkan sama sekali untuk tier gratis bucket IP.
export function buildRecognitionRequest({ task, grid, imageData, key }) {
  const body = {
    task,
    grid,
    image_data: Array.isArray(imageData) ? imageData : [imageData],
  };
  if (key) body.key = key;
  return body;
}

// Respons GET berisi `data` berupa array boolean per sel. Kembalikan indeks
// sel yang true; null bila bentuk respons tidak valid.
export function parseRecognitionGrid(data, cellCount) {
  if (!Array.isArray(data)) return null;
  const max = Number.isInteger(cellCount) && cellCount > 0 ? cellCount : Infinity;
  const picked = [];
  for (let i = 0; i < data.length && i < max; i++) {
    if (data[i] === true) picked.push(i);
  }
  return picked;
}

// Ringkas error API NopeCHA tanpa pernah menyertakan key.
export function describeNopechaError(status, body, apiKey = '') {
  const b = body && typeof body === 'object' ? body : {};
  const code = b.error !== undefined ? ` (${b.error})` : '';
  const msg = b.message || b.error || 'tanpa pesan';
  let hint = '';
  if (status === 400) hint = 'request tidak valid';
  else if (status === 401) hint = 'API key tidak valid';
  else if (status === 403 && Number(b.error) === 12) hint = 'free tier tidak tersedia untuk IP ini';
  else if (status === 403) hint = 'kredit habis';
  else if (status === 429) hint = 'rate limit';
  else if (status >= 500) hint = 'layanan NopeCHA tidak tersedia';
  const text = `HTTP ${status}${code}: ${msg}${hint ? ` [${hint}]` : ''}`;
  return redactSecret(text, apiKey);
}

// Ringkasan frame untuk log saat struktur reCAPTCHA tidak dikenali. Hanya url
// dan judul; tidak ada isi halaman atau kredensial.
export function describeFrames(frames) {
  return (frames || [])
    .map((f) => `${f.name || 'frame'}(${safeUrl(f.url)})`)
    .slice(0, 12);
}

const NOPECHA_HEADERS = { 'Content-Type': 'application/json' };

async function nopechaCreateTask(requestBody, apiKey) {
  let res;
  try {
    res = await fetch(`${NOPECHA_BASE}${NOPECHA_RECAPTCHA_PATH}`, {
      method: 'POST',
      headers: NOPECHA_HEADERS,
      body: JSON.stringify(requestBody),
      signal: AbortSignal.timeout(30000),
    });
  } catch (e) {
    return { ok: false, reason: `POST gagal: ${redactSecret(String(e.message || e).split('\n')[0], apiKey)}` };
  }
  let body = null;
  try { body = await res.json(); } catch { body = null; }
  if (res.status !== 200 || !body || typeof body.data !== 'string' || !body.data) {
    return { ok: false, reason: describeNopechaError(res.status, body, apiKey) };
  }
  return { ok: true, jobId: body.data };
}

async function nopechaGetResult(jobId, apiKey) {
  let res;
  try {
    const query = `id=${encodeURIComponent(jobId)}${apiKey ? `&key=${encodeURIComponent(apiKey)}` : ''}`;
    res = await fetch(`${NOPECHA_BASE}${NOPECHA_RECAPTCHA_PATH}?${query}`, {
      headers: NOPECHA_HEADERS,
      signal: AbortSignal.timeout(30000),
    });
  } catch (e) {
    return { state: 'error', reason: `GET gagal: ${redactSecret(String(e.message || e).split('\n')[0], apiKey)}` };
  }
  let body = null;
  try { body = await res.json(); } catch { body = null; }
  if (res.status === 409) return { state: 'pending' };
  if (res.status === 200 && body && Array.isArray(body.data)) return { state: 'ready', data: body.data };
  if (res.status === 200 && body && body.data == null) return { state: 'pending' };
  return { state: 'error', reason: describeNopechaError(res.status, body, apiKey) };
}

// Submit job reCAPTCHA lalu poll sampai `data` boolean siap atau timeout.
async function solveRecognition({ apiKey, requestBody }) {
  const created = await nopechaCreateTask(requestBody, apiKey);
  if (!created.ok) return { ok: false, reason: created.reason, latencyMs: 0 };
  const started = Date.now();
  while (Date.now() - started < CAPTCHA_TASK_TIMEOUT_MS) {
    await sleep(CAPTCHA_POLL_MS);
    const polled = await nopechaGetResult(created.jobId, apiKey);
    if (polled.state === 'ready') {
      return { ok: true, data: polled.data, jobId: created.jobId, latencyMs: Date.now() - started };
    }
    if (polled.state === 'error') {
      return { ok: false, reason: polled.reason, jobId: created.jobId, latencyMs: Date.now() - started };
    }
  }
  return { ok: false, reason: 'timeout menunggu hasil', jobId: created.jobId, latencyMs: Date.now() - started };
}

// Cari frame checkbox dan frame challenge reCAPTCHA. Toleran terhadap URL
// google.com/recaptcha maupun anchor.recaptcha.google.com; frame dibedakan dari
// isi (anchor vs #rc-imageselect + kanvas gambar), bukan hanya judul.
async function findCaptchaFrames(page) {
  const frames = page.frames();
  let anchorFrame = null;
  let challengeFrame = null;
  for (const frame of frames) {
    const url = frame.url() || '';
    if (!/recaptcha|google\.com\/recaptcha/i.test(url)) continue;
    try {
      const hasAnchor = await frame.locator('#recaptcha-anchor').count() > 0;
      if (hasAnchor && !anchorFrame) { anchorFrame = frame; continue; }
      const hasChallenge = await frame.locator('#rc-imageselect, .rc-imageselect, canvas').count() > 0;
      if (hasChallenge) { challengeFrame = frame; continue; }
    } catch { /* frame bisa terlepas saat navigasi */ }
  }
  return { anchorFrame, challengeFrame, frames };
}

async function readChallengeInfo(frame) {
  return frame.evaluate(() => {
    const scope = document.querySelector('#rc-imageselect') || document.body;
    const titleEl = scope.querySelector('.rc-imageselect-desc-wrapper, .rc-imageselect-desc-no-bg, .rc-imageselect-desc');
    const question = titleEl ? (titleEl.innerText || titleEl.textContent || '').replace(/\s+/g, ' ').trim() : '';
    const cells = scope.querySelectorAll('td, .rc-imageselect-tile, [role="checkbox"]');
    return { question, cellCount: cells.length };
  });
}

// NopeCHA menerima satu gambar grid penuh (data URI) lalu mengembalikan
// boolean per sel. Tangkap tabel grid dari dalam frame challenge.
async function captureGridImage(frame) {
  for (const selector of ['#rc-imageselect table', 'table.rc-imageselect-table-44', 'table.rc-imageselect-table-33', '#rc-imageselect']) {
    try {
      const locator = frame.locator(selector).first();
      if (await locator.count() === 0) continue;
      const buf = await locator.screenshot({ type: 'png' });
      if (buf && buf.length) return `data:image/png;base64,${buf.toString('base64')}`;
    } catch { /* coba selector berikutnya */ }
  }
  return '';
}

async function clickCells(frame, indexes) {
  for (const i of indexes) {
    try {
      await frame.locator('#rc-imageselect td, #rc-imageselect .rc-imageselect-tile, #rc-imageselect [role="checkbox"]').nth(i).click({ timeout: 5000 });
      await sleep(120 + Math.random() * 180);
    } catch { /* sel bisa bergeser setelah klik */ }
  }
}

// Klik checkbox reCAPTCHA bila belum tercentang.
async function ensureCaptchaCheckbox(anchorFrame) {
  try {
    const anchor = anchorFrame.locator('#recaptcha-anchor');
    if (await anchor.count() === 0) return false;
    const checked = await anchor.getAttribute('aria-checked');
    if (checked === 'true') return true;
    await anchor.click({ timeout: 8000 });
    return true;
  } catch {
    return false;
  }
}

async function challengeVisible(page) {
  const { challengeFrame } = await findCaptchaFrames(page);
  if (!challengeFrame) return false;
  try {
    const count = await challengeFrame.locator('#rc-imageselect, .rc-imageselect').count();
    return count > 0;
  } catch {
    return false;
  }
}

// Jalankan solver sampai maksimal CAPTCHA_MAX_ROUNDS putaran. Mengembalikan
// hasil terstruktur tanpa melempar; pemanggil yang memutuskan jatuh ke manual.
// Halaman auth_platform/recaptcha baru merender iframe reCAPTCHA sesudah
// navigasi selesai; tunggu sampai frame checkbox/challenge muncul.
async function waitForCaptchaFrames(page, timeoutMs = 20000) {
  const deadline = Date.now() + timeoutMs;
  while (true) {
    const found = await findCaptchaFrames(page);
    if (found.anchorFrame || found.challengeFrame) return found;
    if (Date.now() >= deadline) return found;
    await sleep(500);
  }
}

export async function solveInstagramCaptcha({ page, apiKey, username }) {
  const { anchorFrame, challengeFrame, frames } = await waitForCaptchaFrames(page, 20000);
  log(`Login @${username}: frame reCAPTCHA: anchor=${!!anchorFrame} challenge=${!!challengeFrame} [${describeFrames(frames.map((f) => ({ name: f.name(), url: f.url() })))}]`);
  if (!anchorFrame && !challengeFrame) {
    try {
      const dom = await page.evaluate(() => {
        const clean = (u) => { try { const x = new URL(u); return `${x.origin}${x.pathname}`; } catch { return ''; } };
        const iframes = [...document.querySelectorAll('iframe')].map((el) => ({
          name: el.title || el.id || el.name || '',
          url: el.src ? clean(el.src) : '',
        }));
        const scripts = [...document.scripts].map((s) => s.src).filter((src) => /recaptcha|arkose|hcaptcha|funcaptcha/i.test(src)).map(clean);
        const holder = document.querySelector('[id*="captcha" i], [class*="captcha" i], iframe');
        return {
          title: document.title || '',
          bodyText: (document.body ? document.body.innerText || '' : '').replace(/\s+/g, ' ').slice(0, 300),
          iframes,
          scripts,
          htmlSnippet: holder ? holder.outerHTML.slice(0, 500) : '',
        };
      });
      log(`Login @${username}: DOM captcha: title=${JSON.stringify(dom.title)} body=${JSON.stringify(dom.bodyText)}`);
      log(`Login @${username}: iframe di halaman captcha: [${describeFrames(dom.iframes)}]`);
      log(`Login @${username}: script captcha: [${dom.scripts.join(', ')}]`);
      if (dom.htmlSnippet) log(`Login @${username}: html captcha: ${dom.htmlSnippet}`);
    } catch { /* diagnostik opsional */ }
    log(`Login @${username}: frame reCAPTCHA tidak ditemukan.`);
    return { ok: false, reason: 'frame captcha tidak ditemukan' };
  }
  // Checkbox dulu; challenge biasanya baru muncul sesudah checkbox diklik.
  if (anchorFrame) {
    await ensureCaptchaCheckbox(anchorFrame);
    await sleep(1500 + Math.random() * 1000);
  }
  for (let round = 1; round <= CAPTCHA_MAX_ROUNDS; round++) {
    const found = await findCaptchaFrames(page);
    if (!found.challengeFrame) {
      // Coba buka challenge lewat checkbox yang mungkin belum terklik.
      if (found.anchorFrame) await ensureCaptchaCheckbox(found.anchorFrame);
      await sleep(1500);
      const retry = await findCaptchaFrames(page);
      if (!retry.challengeFrame) {
        if (await captchaTokenPresent(page)) return { ok: true, rounds: 0 };
        log(`Login @${username}: challenge reCAPTCHA tidak muncul sesudah checkbox (putaran ${round}).`);
        return { ok: false, reason: 'challenge tidak muncul' };
      }
    }
    const frame = (await findCaptchaFrames(page)).challengeFrame;
    const info = await readChallengeInfo(frame).catch(() => null);
    if (!info) { await sleep(1000); continue; }
    const cellCount = Number(info.cellCount) || 0;
    const gridSize = pickCaptchaGridSize(cellCount);
    if (!gridSize) {
      log(`Login @${username}: grid reCAPTCHA tidak dikenal (${cellCount} sel).`);
      return { ok: false, reason: `grid tidak dikenal (${cellCount} sel)` };
    }
    if (!info.question) {
      log(`Login @${username}: teks pertanyaan reCAPTCHA kosong.`);
      return { ok: false, reason: 'pertanyaan kosong' };
    }
    const gridImage = await captureGridImage(frame);
    if (!gridImage) {
      log(`Login @${username}: tangkapan grid reCAPTCHA gagal diambil.`);
      return { ok: false, reason: 'gambar grid gagal diambil' };
    }
    const body = buildRecognitionRequest({ task: info.question, grid: gridSize, imageData: gridImage, key: apiKey });
    const solved = await solveRecognition({ apiKey, requestBody: body });
    if (!solved.ok) {
      log(`Login @${username}: NopeCHA gagal di putaran ${round} (${((solved.latencyMs || 0) / 1000).toFixed(1)} dtk): ${redactSecret(solved.reason, apiKey)}`);
      return { ok: false, reason: solved.reason };
    }
    const picks = parseRecognitionGrid(solved.data, cellCount);
    if (picks === null) {
      log(`Login @${username}: respons NopeCHA bukan array boolean (job ${solved.jobId}).`);
      return { ok: false, reason: 'respons NopeCHA tidak valid' };
    }
    log(`Login @${username}: putaran ${round} ${gridSize} "${info.question.slice(0, 80)}" job ${solved.jobId} -> sel [${picks.join(',')}] (${(solved.latencyMs / 1000).toFixed(1)} dtk)`);
    if (!picks.length) {
      // Larik kosong memicu captcha memuat ulang; cukup tunggu putaran berikut.
      await sleep(1500 + Math.random() * 1000);
      continue;
    }
    await clickCells(frame, picks);
    await sleep(400 + Math.random() * 400);
    try {
      const verify = frame.locator('#recaptcha-verify-button').first();
      if (await verify.count() > 0) {
        await verify.click({ timeout: 8000 });
        await sleep(1200 + Math.random() * 800);
      }
    } catch { /* tombol verify bisa hilang saat challenge selesai */ }
    // Challenge hilang atau token muncul berarti selesai; putaran berikutnya
    // memeriksa ulang dan keluar bila sudah tidak ada challenge.
    if (!(await challengeVisible(page)) || await captchaTokenPresent(page)) return { ok: true, rounds: round };
  }
  return { ok: false, reason: `melebihi ${CAPTCHA_MAX_ROUNDS} putaran` };
}

async function captchaTokenPresent(page) {
  try {
    return await page.evaluate(() => {
      const el = document.querySelector('#g-recaptcha-response, textarea[name="g-recaptcha-response"]');
      return !!(el && String(el.value || '').length > 20);
    });
  } catch { return false; }
}

async function autoLoginAccount({ chromePath, username, password, captchaWaitMs }) {
  // Satu profil per akun: login otomatis selalu multi-akun, jadi
  // PRSOCIAL_PROFILE tidak dipakai di sini.
  const profileDir = join(homedir(), `.prsocial-ig-${username}`);
  mkdirSync(profileDir, { recursive: true });
  clearStaleProfileLock(profileDir);
  let context = null;
  try {
    context = await chromium.launchPersistentContext(profileDir, {
      executablePath: chromePath,
      headless: false,
      viewport: { width: 1280, height: 900 },
      args: ['--disable-blink-features=AutomationControlled'],
    });
    const page = context.pages()[0] || (await context.newPage());

    // (a) Profil yang sesinya masih hidup dilewati tanpa menyentuh form.
    if (await ensureLoggedIn(page)) return { status: 'already' };

    // (b) Isi form login. Jeda kecil supaya ritme pengisian tidak terlalu
    // seragam; password hanya masuk ke input. Pakai elemen terlihat supaya
    // input tersembunyi tidak pernah dipilih.
    await page.goto('https://www.instagram.com/accounts/login/', { waitUntil: 'domcontentloaded', timeout: 60000 });
    await page.waitForSelector('input[name="email"]:visible, input[name="username"]:visible', { timeout: 30000 });
    await sleep(400 + Math.random() * 400);
    const userLoc = (await page.locator('input[name="email"]:visible').count()) > 0
      ? page.locator('input[name="email"]:visible').first()
      : page.locator('input[name="username"]:visible').first();
    await userLoc.click();
    await sleep(200 + Math.random() * 300);
    await userLoc.fill(username);
    await sleep(300 + Math.random() * 400);
    const passLoc = (await page.locator('input[name="pass"]:visible').count()) > 0
      ? page.locator('input[name="pass"]:visible').first()
      : page.locator('input[type="password"]:visible').first();
    await passLoc.click();
    await sleep(200 + Math.random() * 300);
    await passLoc.fill(password);
    await sleep(400 + Math.random() * 500);

    // (c) Satu klik submit per akun per run. Percobaan ulang kredensial bisa
    // menaikkan akun ke checkpoint, jadi tidak ada retry di mana pun. Tombol
    // "Log in" Instagram adalah div[role="button"]; input[type="submit"] ada
    // tapi tersembunyi (0x0), jadi tidak pernah dipakai.
    const submit = await waitVisibleLoginButton(page, 30000);
    if (!submit) throw new Error('Tombol Log in yang terlihat tidak ditemukan');
    await submit.click({ timeout: 15000 });

    const first = await waitLoginOutcome(page, LOGIN_SUBMIT_WAIT_MS);
    log(`Login @${username}: setelah submit -> ${first.outcome} (${safeUrl(first.evidence && first.evidence.url)})`);
    if (first.outcome === 'unknown') {
      log(`Login @${username}: halaman saat unknown -> ${sanitizeBodySnippet(first.evidence && first.evidence.bodyText)}`);
    }
    if (first.outcome === 'logged_in') return { status: 'logged_in' };
    if (first.outcome === 'bad_credentials') return { status: 'bad_credentials' };

    // (e) Captcha atau checkpoint butuh manusia. Untuk captcha, coba solver
    // NopeCHA lebih dulu (key opsional) selama solver tidak dinonaktifkan.
    // Jendela tetap dibiarkan terbuka sebagai fallback manual; tidak ada
    // percobaan kredensial ulang.
    if (first.outcome === 'captcha' || first.outcome === 'challenge') {
      const kind = first.outcome === 'captcha' ? 'captcha' : 'verifikasi';
      if (first.outcome === 'captcha') {
        const apiKey = loadNopechaKey();
        if (captchaSolverEnabled(process.env)) {
          log(`Login @${username}: captcha muncul. Mencoba solver NopeCHA${apiKey ? '' : ' (keyless)'}...`);
          const solved = await solveInstagramCaptcha({ page, apiKey, username });
          if (solved.ok) {
            log(`Login @${username}: captcha selesai di putaran ${solved.rounds}. Menunggu login...`);
            if (await waitForLoggedIn(page, captchaWaitMs)) return { status: 'logged_in' };
            return { status: 'needs_manual' };
          }
          log(`Login @${username}: solver captcha gagal (${redactSecret(solved.reason, apiKey)}). Lanjut manual.`);
        } else {
          log(`Login @${username}: solver captcha nonaktif (IG_CAPTCHA_SOLVER=0). Lanjut manual.`);
        }
      }
      log(`Login @${username}: ${kind} muncul. Selesaikan verifikasi di jendela browser; jendela dibiarkan terbuka sampai ${Math.round(captchaWaitMs / 1000)} dtk.`);
      if (await waitForLoggedIn(page, captchaWaitMs)) return { status: 'logged_in' };
      return { status: 'needs_manual' };
    }

    return { status: 'unknown' };
  } catch (e) {
    const detail = redactSecret(String(e.message || e).split('\n')[0], password);
    return { status: 'error', detail: redactSecret(detail, loadNopechaKey()) };
  } finally {
    await context?.close().catch(() => {});
  }
}

const AUTO_LOGIN_LABEL = {
  already: 'dilewati (sudah login)',
  logged_in: 'OK',
  needs_manual: 'butuh verifikasi manual',
  bad_credentials: 'gagal kredensial',
  unknown: 'status tidak diketahui',
  error: 'gagal',
};

async function runAutoLogin() {
  const credentials = loadIgCredentials();
  if (!credentials) {
    console.error('IG_USERNAMES atau IG_PASSWORD tidak ditemukan di .env atau environment.');
    return 1;
  }
  let targets = credentials.usernames;
  if (AUTO_LOGIN_USER) {
    const match = credentials.usernames.find((u) => u.toLowerCase() === AUTO_LOGIN_USER.toLowerCase());
    if (!match) {
      console.error(`Username @${AUTO_LOGIN_USER} tidak ada di IG_USERNAMES.`);
      return 1;
    }
    targets = [match];
  }
  const chromePath = findChrome();
  if (!chromePath) {
    console.error('Chromium Playwright tidak ditemukan. Jalankan: npx playwright install chromium');
    return 1;
  }
  const captchaWaitMs = envNumber('IG_LOGIN_CAPTCHA_WAIT_MS', 120000);
  const pauseMs = envNumber('IG_LOGIN_PAUSE_MS', 120000);
  const results = [];
  for (let i = 0; i < targets.length; i++) {
    const username = targets[i];
    log(`Login otomatis @${username}...`);
    const result = await autoLoginAccount({ chromePath, username, password: credentials.password, captchaWaitMs });
    results.push({ username, ...result });
    if (result.status === 'needs_manual') {
      log(`Login @${username}: verifikasi tidak selesai dalam batas waktu. Pakai: node runner.mjs --login`);
    }
    // Jeda antar-akun selalu positif; jitter kecil supaya ritme tidak seragam.
    if (i < targets.length - 1) {
      const wait = pauseMs + Math.random() * Math.min(5000, pauseMs);
      log(`Jeda ${Math.round(wait / 1000)} dtk sebelum akun berikutnya.`);
      await sleep(wait);
    }
  }
  let ready = 0;
  for (const r of results) {
    const label = r.status === 'error' && r.detail ? `gagal (${r.detail})` : (AUTO_LOGIN_LABEL[r.status] || r.status);
    log(`Login @${r.username}: ${label}`);
    if (r.status === 'already' || r.status === 'logged_in') ready++;
  }
  log(`Selesai. ${ready}/${results.length} akun siap.`);
  return ready === results.length ? 0 : 1;
}

// ---------- Alur utama ----------

// Segarkan status konfirmasi sebelum setiap putaran. Like pertama adalah ujian,
// jadi follow tidak boleh diambil sebelum server bilang confirmed. Satu akun
// gagal disiapkan bukan alasan menghentikan run: timeout buka browser, kunci
// profil, atau balasan bukan JSON hanya melewati akun itu pada putaran ini.
// Sesi mati, checkpoint, dan captcha tetap menghentikan run karena mengulanginya
// hanya menghasilkan galat yang sama. Mengembalikan akun yang dilewati supaya
// pemanggil tidak perlu menebak.
export async function prepareAccount({ api, browser, accounts }) {
  const skippedAccounts = [];
  for (const account of accounts) {
    const before = canTakeFollow(account.confirm);
    try {
      const info = await settleConfirm({ api, browser, username: account.username });
      if (info) account.confirm = info;
    } catch (e) {
      if (sessionAbort(e.code)) {
        throw new Error(`Sesi Instagram butuh perhatian (${e.code}). Jalankan: node runner.mjs --login dengan PRSOCIAL_PROFILE yang sama`);
      }
      log(`Cek konfirmasi @${account.username} gagal: ${e.code || ''} ${String(e.message).split('\n')[0]}. Akun dilewati putaran ini.`);
      skippedAccounts.push(account.username);
      continue;
    }
    if (!before && canTakeFollow(account.confirm)) {
      log(`@${account.username} terkonfirmasi. Follow sekarang terbuka.`);
    }
  }
  return { skipped: skippedAccounts };
}

async function main() {
  // Login otomatis berdiri sendiri: tidak login ke dashboard, tidak membaca
  // order, dan tidak membutuhkan PRSOCIAL_API_KEY.
  if (AUTO_LOGIN) {
    process.exitCode = await runAutoLogin();
    return;
  }
  const key = loadKey();
  if (!key) {
    console.error('PRSOCIAL_API_KEY tidak ditemukan. Isi .env atau set environment variable.');
    process.exit(1);
  }
  const chromePath = findChrome();
  if (!chromePath) {
    console.error('Chromium Playwright tidak ditemukan. Jalankan: npx playwright install chromium');
    process.exit(1);
  }

  if (LOGIN_FLAG) {
    const context = await chromium.launchPersistentContext(PROFILE_DIR, {
      executablePath: chromePath,
      headless: false,
      viewport: { width: 1280, height: 900 },
      args: ['--disable-blink-features=AutomationControlled'],
    });
    const page = context.pages()[0] || (await context.newPage());
    try {
      await page.goto('https://www.instagram.com/accounts/login/', { waitUntil: 'domcontentloaded' });
    } catch (e) {
      await context.close().catch(() => {});
      throw e;
    }
    console.log('Jendela terbuka. Login Instagram, selesaikan verifikasi bila muncul, lalu tutup jendela browser.');
    await new Promise((resolve) => context.on('close', resolve));
    return;
  }

  // API tidak butuh browser: APIRequestContext punya cookie jar sendiri.
  const apiCtx = await request.newContext({ baseURL: DASHBOARD });
  const api = makeApi(apiCtx);
  const browser = makeBrowser(chromePath);
  // Surface order lama yang pernah dieksekusi tapi belum terlapor. Server
  // tidak menerima laporan otomatis untuk order ini, TTL server sudah lewat.
  checkJournalAtStartup();

  try {
    log('Login dashboard...');
    const loginRes = await apiCtx.post('/login', { form: { key, next: '/' }, maxRedirects: 0, timeout: 30000 });
    if (loginRes.status() >= 400) {
      console.error(`Login dashboard gagal (HTTP ${loginRes.status()}). Periksa PRSOCIAL_API_KEY.`);
      process.exit(1);
    }
    log('Login dashboard OK. Mengambil layanan dan akun...');
    const services = (await api('/services')).services || [];
    log(`Dapat ${services.length} layanan. Mengambil akun...`);
    const accounts = ((await api('/accounts?limit=500')).accounts || []).filter((a) => a.status === 'active');
    log(`Dapat ${accounts.length} akun aktif.`);

    if (DRY_RUN) {
      log(`Dry run: login dashboard OK, ${services.length} layanan, ${accounts.length} akun aktif.`);
      for (const s of services) log(`  layanan ${s.service_id}: ${s.name} (${s.action}), reward $${s.reward}, jeda ${s.delay} dtk`);
      for (const a of accounts) log(`  akun @${a.username}, status ${a.status}, konfirmasi ${a.confirm ? a.confirm.state : '-'}`);
      log('Dry run tidak mengambil order dan tidak menyentuh Instagram.');
      return;
    }

    if (!services.length) throw new Error('Tidak ada layanan dari server.');
    if (!accounts.length) throw new Error('Tidak ada akun Instagram aktif di key ini.');

    // Chromium bisa crash saat membuka Instagram (terlihat di X11). Coba beberapa kali
    // sebelum menyerah; unit systemd juga mengulang proses bila ini gagal total.
    let sessionUser = null;
    let loginOk = false;
    for (let attempt = 1; attempt <= 3 && !loginOk; attempt++) {
      try {
        const firstPage = await browser.open();
        loginOk = await ensureLoggedIn(firstPage);
        if (loginOk) sessionUser = await loggedInUsername(firstPage);
      } catch (e) {
        log(`Percobaan ${attempt}/3 membuka Instagram gagal: ${String(e.message).split('\n')[0]}`);
        await browser.close();
        await sleep(10000 * attempt);
        continue;
      }
      await browser.close();
      if (!loginOk) {
        log(`Percobaan ${attempt}/3: sesi Instagram tidak terbaca.`);
        await sleep(10000 * attempt);
      }
    }
    if (!loginOk) {
      console.error('Sesi Instagram belum ada di profil ini. Jalankan dulu: npm run runner -- --login');
      process.exit(1);
    }
    log('Sesi Instagram OK.');
    if (!sessionUser) {
      console.error('Tidak bisa membaca username Instagram yang login. Jalankan --login lagi.');
      process.exit(1);
    }
    log(`Sesi Instagram login sebagai @${sessionUser}. Hanya order untuk akun ini yang dikerjakan.`);
    const workable = accounts.filter((a) => a.username.toLowerCase() === sessionUser.toLowerCase());
    if (!workable.length) {
      console.error(`Akun @${sessionUser} tidak ada di daftar akun aktif key ini. Tidak ada yang bisa dikerjakan.`);
      process.exit(1);
    }

    let done = 0;
    let skipped = 0;
    // Cooldown per "layanan:akun" diingat lintas putaran.
    // retry_after dari server BUKAN waktu tunggu nyata: setiap percobaan getOrder
    // memperpanjang jendela flood, jadi polling rapat justru menjaga flood hidup.
    // Terbukti: diam 180 dtk lalu satu panggilan -> "empty" (bukan "flood").
    // Karena itu pakai backoff eksponensial per slot, bukan angka retry_after.
    const cooldownUntil = new Map();
    const missStreak = new Map();
    // Dokumen PR.SOCIAL: empty -> cooldown 60 dtk; flood -> tunggu retry_after.
    // Backoff eksponensial hanya untuk pengaman bila retry_after tidak ada.
    const BACKOFF_BASE_MS = Number(process.env.PRSOCIAL_BACKOFF_BASE_MS || 60000);
    const BACKOFF_MAX_MS = Number(process.env.PRSOCIAL_BACKOFF_MAX_MS || 300000);
    const backoffFor = (slot) => {
      const n = (missStreak.get(slot) || 0) + 1;
      missStreak.set(slot, n);
      return nextBackoff(n, BACKOFF_BASE_MS, BACKOFF_MAX_MS);
    };

    // Setelah like dilaporkan, server memeriksa like itu sebelum akun boleh
    // menerima follow. Tunggu keputusan supaya putaran berikutnya tidak salah.
    async function noteLikeSettled(account, service) {
      // Lookup pemilik order gagal: satu baris log, tanpa promosi akun lain.
      if (!account) {
        log('Akun pemilik order tidak ada di daftar akun aktif. Promosi konfirmasi dilewati.');
        return;
      }
      if (service.action !== 'like' || canTakeFollow(account.confirm)) return;
      const info = await waitConfirmSettled(api, account.username);
      if (!info) return;
      account.confirm = info;
      if (info.state === 'confirmed') log(`@${account.username} terkonfirmasi: like pertama terlihat server. Follow sekarang terbuka.`);
      else if (info.state === 'failed') log(`@${account.username} belum terkonfirmasi: like tidak terlihat. Ambil ujian berikutnya nanti.`);
      else log(`@${account.username} masih ${info.state} setelah menunggu. Cek lagi nanti.`);
    }


    // Lepas order ke server lalu catat pelepasan di jurnal, supaya riwayat
    // order tidak menggantung hanya karena proses berhenti di tengah jalan.
    // Target ikut dicatat bila pemanggil punya hasil parseTarget, supaya
    // record released tidak kehilangan profil/post penyebabnya.
    async function ignoreOrder(orderId, accountName, reason, target) {
      await api(`/ignore?order_id=${orderId}&account_identity=${encodeURIComponent(accountName)}`).catch(() => {});
      appendJournal(releaseRecord({
        orderId,
        account: accountName,
        reason,
        target: target && target.target,
        targetType: target && target.type,
      }));
    }

    // Mode batch (direkomendasikan dokumen): satu panggilan /getOrders mengambil
    // order untuk semua akun bebas sekaligus. Lebih sedikit request dan server
    // sendiri yang memilih akun (least recently worked first).
    async function runBatchPass() {
      for (const service of services) {
        if (done >= MAX_ORDERS) break;
        if (service.action === 'follow' && workable.some((a) => !canTakeFollow(a.confirm))) {
          log(`Follow butuh akun terkonfirmasi. Lewati layanan ${service.service_id}.`);
          continue;
        }
        const slot = `batch:${service.service_id}`;
        const waitLeft = (cooldownUntil.get(slot) || 0) - Date.now();
        if (waitLeft > 0) {
          log(`Layanan ${service.service_id} masih cooldown ${Math.round(waitLeft / 1000)} dtk (batch).`);
          continue;
        }
        log(`Batch layanan ${service.service_id} ${service.name} (${service.action}), avail ${service.available}.`);
        let issued = [];
        try {
          const res = await api('/getOrders', { method: 'POST', body: JSON.stringify({ service_id: service.service_id, count: 50 }) });
          issued = res.orders || [];
        } catch (e) {
          log(`Batch gagal: ${e.code || ''} ${e.message}`);
          const waitMs = (e.retryAfter ? e.retryAfter * 1000 : backoffFor(slot)) + 3000;
          cooldownUntil.set(slot, Date.now() + waitMs);
          log(`Diam ${Math.round(waitMs / 1000)} dtk untuk layanan ${service.service_id}.`);
          continue;
        }
        if (!issued.length) {
          // Dokumen: empty pada /getOrders = cooldown 60 dtk untuk key pada service itu.
          const waitMs = 60000 + Math.random() * 10000;
          cooldownUntil.set(slot, Date.now() + waitMs);
          log(`Batch kosong. Diam ${Math.round(waitMs / 1000)} dtk.`);
          continue;
        }
        missStreak.delete(slot);
        log(`Batch dapat ${issued.length} order.`);

        for (let oi = 0; oi < issued.length; oi++) {
          const order = issued[oi];
          if (done >= MAX_ORDERS) {
            // Batch sudah diambil sekaligus: lepas sisa order yang belum
            // dikerjakan, jangan biarkan tertahan sampai TTL server.
            for (const rest of issued.slice(oi)) {
              const restTarget = parseTarget(rest.url);
              // Sama seperti jalur single: URL yang tidak dikenali tidak punya
              // target sah, jadi URL mentahnya tetap dicetak supaya baris
              // server yang rusak terlihat walau jurnal tidak bisa menyebutnya.
              if (!restTarget) log(`Order #${rest.order_id}: URL tidak dikenali (${rest.url}). Lepas.`);
              await ignoreOrder(rest.order_id, rest.account, 'batas order tercapai', restTarget);
              skipped++;
            }
            break;
          }
          // Target dibaca sebelum cek akun: order yang dilepas karena akunnya
          // tidak cocok tetap harus menyebut profil/post penyebabnya di jurnal.
          const target = parseTarget(order.url);
          // Baris batch tanpa `account` (atau berisi angka/objek) dulu melempar
          // TypeError di luar try dan mematikan seluruh pass. Satu baris rusak
          // cukup dilepas, sama seperti baris lain yang tidak bisa dikerjakan.
          if (typeof order.account !== 'string' || !order.account) {
            log(`Order #${order.order_id}: akun tidak dikenali (${JSON.stringify(order.account)}). Lepas.`);
            await ignoreOrder(order.order_id, order.account, 'akun tidak dikenali', target);
            skipped++;
            continue;
          }
          // Hanya kerjakan order untuk akun yang benar-benar login di browser ini.
          if (order.account.toLowerCase() !== sessionUser.toLowerCase()) {
            log(`Order #${order.order_id} untuk @${order.account}, bukan @${sessionUser}. Lepas.`);
            await ignoreOrder(order.order_id, order.account, 'akun tidak cocok', target);
            skipped++;
            continue;
          }
          const mismatch = actionFitsTarget(service.action, target);
          if (mismatch) {
            log(`Order #${order.order_id}: ${mismatch}. Lepas.`);
            await ignoreOrder(order.order_id, order.account, mismatch, target);
            skipped++;
            continue;
          }
          log(`Order #${order.order_id} @${order.account}: ${service.action} ${target.type} ${target.target}.`);
          await sleep(jittered(1500));

          let result;
          try {
            const page = await browser.open();
            result = service.action === 'follow'
              ? await doFollow(page, target.target)
              : await doLike(page, target.target);
          } catch (e) {
            log(`Browser gagal: ${String(e.message).split('\n')[0]}. Lepas order #${order.order_id}.`);
            await browser.close();
            await ignoreOrder(order.order_id, order.account, 'browser gagal', target);
            skipped++;
            await sleep(20000);
            continue;
          }
          await browser.close();

          if (!result.ok) {
            if (sessionAbort(result.code)) {
              log(`Sesi Instagram butuh perhatian (${result.code}). Order #${order.order_id} dibiarkan, run dihentikan supaya tidak melepas order lain.`);
              throw new Error(`Sesi Instagram butuh perhatian (${result.code}). Jalankan: node runner.mjs --login dengan PRSOCIAL_PROFILE yang sama`);
            }
            const tag = result.already ? 'Tidak ada aksi' : 'Aksi gagal';
            // Kode ikut dicetak: catatan saja tidak cukup untuk membedakan
            // profil private, halaman hilang, dan scope yang berubah.
            log(`${tag}: ${result.code ? `[${result.code}] ` : ''}${result.note}. Order #${order.order_id} dilepas tanpa dilaporkan.`);
            await ignoreOrder(order.order_id, order.account, result.code || result.note || 'aksi gagal', target);
            skipped++;
            continue;
          }

          // Catat dulu sebelum jeda dan /report: bila proses mati di jendela
          // ini, jurnal tetap menyimpan order yang sudah dieksekusi.
          logExecuted({ orderId: order.order_id, account: order.account, action: service.action, target });
          await sleep(3000);
          try {
            const rep = await api('/report', { method: 'POST', body: JSON.stringify({ reports: [{ order_id: order.order_id, account: order.account }] }) });
            const rr = readReportResult(rep);
            if (!rr.ok) throw new ApiError(rr.error || 'report_rejected', rr.error || 'ditolak');
            log(`Order #${order.order_id} dilaporkan (${result.note}), status ${rr.status}.`);
            appendJournal({ ts: new Date().toISOString(), order_id: order.order_id, account: order.account, state: 'reported', status: rr.status });
            done++;
            await noteLikeSettled(settledAccountFor(workable, order.account), service);
          } catch (e) {
            log(`Lapor gagal: ${e.code || ''} ${e.message}. Order #${order.order_id} dipegang.`);
            // Sama seperti mode single: order yang sudah dikerjakan jangan
            // ditinggal hanya karena satu laporan gagal sesaat. Ulangi
            // dengan backoff; kode permanen langsung selesai tanpa retry.
            if (['order_closed', 'order_not_taken', 'order_not_found'].includes(e.code)) {
              skipped++;
            } else {
              let reported = false;
              let dead = false;
              for (let attempt = 1; attempt <= 3 && !reported && !dead; attempt++) {
                const backoff = Math.min(15000 * attempt, 45000);
                log(`Coba lapor ulang #${attempt}/3 untuk order #${order.order_id} dalam ${Math.round(backoff / 1000)} dtk.`);
                await sleep(backoff);
                try {
                  const rep = await api('/report', { method: 'POST', body: JSON.stringify({ reports: [{ order_id: order.order_id, account: order.account }] }) });
                  const rr = readReportResult(rep);
                  if (!rr.ok) throw new ApiError(rr.error || 'report_rejected', rr.error || 'ditolak');
                  log(`Order #${order.order_id} dilaporkan pada percobaan ulang #${attempt}.`);
                  appendJournal({ ts: new Date().toISOString(), order_id: order.order_id, account: order.account, state: 'reported', status: rr.status });
                  done++;
                  reported = true;
                  await noteLikeSettled(settledAccountFor(workable, order.account), service);
                } catch (e2) {
                  log(`Percobaan ulang #${attempt} gagal: ${e2.code || ''} ${e2.message}`);
                  lastError = e2.code || String(e2.message).split('\n')[0];
                  if (['order_closed', 'order_not_taken', 'order_not_found'].includes(e2.code)) {
                    dead = true;
                    skipped++;
                  }
                }
              }
              if (!reported && !dead) {
                log(`Order #${order.order_id} belum terlapor setelah 3 percobaan. Biarkan dipegang; cek dashboard.`);
                logUnreported({ orderId: order.order_id, account: order.account, code: lastError });
              }
            }
          }

          if (done < MAX_ORDERS) {
            const gap = jittered((service.delay || 15) * 1000 * DELAY_MULT);
            log(`Jeda ${Math.round(gap / 1000)} dtk.`);
            await sleep(gap);
          }
        }
      }
    }

    async function runPass() {
      for (const service of services) {
        if (done >= MAX_ORDERS) break;
        log(`Layanan ${service.service_id} ${service.name} (aksi ${service.action}), reward $${service.reward}, jeda ${service.delay} dtk.`);

        for (const account of workable) {
          if (done >= MAX_ORDERS) break;
          if (service.action === 'follow' && !canTakeFollow(account.confirm)) {
            log(`@${account.username} belum terkonfirmasi (${account.confirm?.state || 'tanpa status'}). Lewati follow; kerjakan like dulu.`);
            continue;
          }

          const slot = `${service.service_id}:${account.username}`;
          const waitLeft = (cooldownUntil.get(slot) || 0) - Date.now();
          if (waitLeft > 0) {
            log(`@${account.username} layanan ${service.service_id} masih cooldown ${Math.round(waitLeft / 1000)} dtk. Lewati putaran ini.`);
            continue;
          }

          for (let n = 0; n < MAX_ORDERS && done < MAX_ORDERS; n++) {
            let order;
            try {
              const res = await api(`/getOrder?service_id=${service.service_id}&account_identity=${encodeURIComponent(account.username)}`);
              order = res.response || {};
            } catch (e) {
              log(`Ambil order gagal: ${e.code || ''} ${e.message}`);
              if (e.code === 'empty') {
                // Dokumen: empty memulai cooldown 60 dtk untuk akun ini pada service ini.
                const waitMs = (e.retryAfter ? e.retryAfter * 1000 : backoffFor(slot)) + 3000;
                cooldownUntil.set(slot, Date.now() + waitMs);
                log(`Kosong untuk @${account.username} layanan ${service.service_id}. Diam ${Math.round(waitMs / 1000)} dtk (backoff).`);
                break;
              }
              if (e.code === 'account_not_confirmed') {
                // Like pertama adalah ujian. Follow tetap diblokir sampai server
                // melihat like itu, tetapi like tidak boleh ikut diblokir.
                const how = e.data && e.data.confirm ? e.data.confirm.how : 'like_task';
                if (service.action === 'follow') {
                  log(`@${account.username} belum terkonfirmasi (${how}). Follow dilewati; like pertama adalah ujian.`);
                  cooldownUntil.set(slot, Date.now() + 30 * 60 * 1000);
                } else {
                  const waitMs = (e.retryAfter ? e.retryAfter * 1000 : 60000) + 3000;
                  log(`Like untuk @${account.username} ditahan server (${how}). Diam ${Math.round(waitMs / 1000)} dtk.`);
                  cooldownUntil.set(slot, Date.now() + waitMs);
                }
                break;
              }
              if (['account_check_pending', 'account_check_failed', 'account_not_linked'].includes(e.code)) {
                log(`Akun @${account.username} diblokir server (${e.code}). Lewati slot ini 30 menit.`);
                cooldownUntil.set(slot, Date.now() + 30 * 60 * 1000);
                break;
              }
              if (e.code === 'flood' || e.code === 'account_limit' || e.code === 'account_paused') {
                // flood juga dipakai saat akun masih memegang assignment (TTL 600 dtk).
                const waitMs = (e.retryAfter ? e.retryAfter * 1000 : backoffFor(slot)) + 5000;
                // account_paused bisa berarti akun diistirahatkan server sampai sehari.
                // Menunggu selama itu di dalam satu proses tidak berguna: berhenti dan beri tahu.
                if (e.code === 'account_paused' && waitMs > 3600 * 1000) {
                  // Rest panjang (bisa sehari). Mode default menunggu sampai rest_until
                  // selesai lalu lanjut; PRSOCIAL_WAIT_REST=0 untuk langsung berhenti.
                  if (process.env.PRSOCIAL_WAIT_REST === '0') {
                    const hours = (waitMs / 3600000).toFixed(1);
                    throw new Error(
                      `@${account.username} sedang diistirahatkan server (account_paused) sekitar ${hours} jam. ` +
                      `Lihat /accounts/limits untuk rest_until dan rest_reason.`
                    );
                  }
                  let restUntil = Date.now() + waitMs;
                  try {
                    const lim = await api(`/accounts/limits?usernames=${encodeURIComponent(account.username)}`);
                    const row = (lim.accounts || [])[0];
                    if (row && row.rest_until) restUntil = Date.parse(row.rest_until);
                    log(`@${account.username} rest (${row?.rest_reason || 'refusals'}) sampai ${new Date(restUntil).toLocaleString('id-ID')}.`);
                  } catch { /* pakai retry_after sebagai perkiraan */ }
                  // Tunggu dalam potongan 15 menit sambil mencatat sisa waktu.
                  while (Date.now() < restUntil) {
                    const left = restUntil - Date.now();
                    log(`Menunggu rest @${account.username}: sisa ${(left / 3600000).toFixed(1)} jam.`);
                    await sleep(Math.min(left, 15 * 60 * 1000));
                  }
                  log(`Rest @${account.username} selesai. Lanjut mengambil order.`);
                  missStreak.delete(slot);
                  break;
                }
                cooldownUntil.set(slot, Date.now() + waitMs);
                log(`${e.code} untuk @${account.username} layanan ${service.service_id}. Diam ${Math.round(waitMs / 1000)} dtk (backoff), jangan polling.`);
                break;
              }
              await sleep((e.retryAfter || 30) * 1000);
              continue;
            }
            if (!order.id || !order.url) {
              log('Server tidak mengembalikan order yang valid. Berhenti.');
              break;
            }
            missStreak.delete(slot);

            const target = parseTarget(order.url);
            if (!target) {
              log(`Order #${order.id}: URL tidak dikenali (${order.url}). Lepas.`);
              await ignoreOrder(order.id, account.username, 'url tidak dikenali');
              skipped++;
              continue;
            }
            const mismatch = actionFitsTarget(service.action, target);
            if (mismatch) {
              log(`Order #${order.id}: ${mismatch} (${order.url}). Lewati dan lepas.`);
              await ignoreOrder(order.id, account.username, mismatch, target);
              skipped++;
              continue;
            }

            log(`Order #${order.id} @${account.username}: ${service.action} ${target.type} ${target.target}.`);
            await sleep(jittered(1500));

            let result;
            try {
              const page = await browser.open();
              result = service.action === 'follow'
                ? await doFollow(page, target.target)
                : await doLike(page, target.target);
            } catch (e) {
              log(`Browser gagal: ${String(e.message).split('\n')[0]}. Order #${order.id} dilepas, runner lanjut.`);
              await browser.close();
              await ignoreOrder(order.id, account.username, 'browser gagal', target);
              skipped++;
              await sleep(20000);
              continue;
            }
            await browser.close();

            if (!result.ok) {
              if (sessionAbort(result.code)) {
                log(`Sesi Instagram butuh perhatian (${result.code}). Order #${order.id} dibiarkan, run dihentikan supaya tidak melepas order lain.`);
                throw new Error(`Sesi Instagram butuh perhatian (${result.code}). Jalankan: node runner.mjs --login dengan PRSOCIAL_PROFILE yang sama`);
              }
              const tag = result.already ? 'Tidak ada aksi' : 'Aksi gagal';
              // Kode ikut dicetak, sama seperti jalur batch di atas.
              log(`${tag}: ${result.code ? `[${result.code}] ` : ''}${result.note}. Order #${order.id} dilepas tanpa dilaporkan.`);
              await ignoreOrder(order.id, account.username, result.code || result.note || 'aksi gagal', target);
              skipped++;
              if (!result.already) await sleep(15000);
              continue;
            }

            // Catat dulu sebelum jeda dan /report: bila proses mati di jendela
            // ini, jurnal tetap menyimpan order yang sudah dieksekusi.
            logExecuted({ orderId: order.id, account: account.username, action: service.action, target });
            await sleep(3000);
            try {
              // /report membalas HTTP 200 walau ditolak: status ada di results[0].ok.
              // Tanpa cek ini, order yang ditolak dihitung sukses dan hilang tanpa reward.
              const rep = await api(`/report`, { method: 'POST', body: JSON.stringify({ reports: [{ order_id: order.id, account: account.username }] }) });
              const rep2 = readReportResult(rep);
              if (!rep2.ok) {
                throw new ApiError(rep2.error || 'report_rejected', `Laporan ditolak server: ${rep2.error || 'tidak diketahui'}`);
              }
              log(`Order #${order.id} dilaporkan (${result.note}), status server: ${rep2.status}.`);
              appendJournal({ ts: new Date().toISOString(), order_id: order.id, account: account.username, state: 'reported', status: rep2.status });
              done++;
              await noteLikeSettled(account, service);
            } catch (e) {
              log(`Lapor gagal: ${e.code || ''} ${e.message}. Order #${order.id} tetap dipegang.`);
              // Order yang sudah tidak berlaku: tidak ada gunanya retry.
              if (['order_closed', 'order_not_taken', 'order_not_found'].includes(e.code)) {
                skipped++;
              } else {
                // Transien (busy/flood/report_rejected/not_json): coba lapor lagi sebelum lanjut.
                let reported = false;
                let lastError = null;
                for (let attempt = 1; attempt <= 3 && !reported; attempt++) {
                  const backoff = Math.min(15000 * attempt, 45000);
                  log(`Coba lapor ulang #${attempt}/3 untuk order #${order.id} dalam ${Math.round(backoff / 1000)} dtk.`);
                  await sleep(backoff);
                  try {
                    const rep = await api(`/report`, { method: 'POST', body: JSON.stringify({ reports: [{ order_id: order.id, account: account.username }] }) });
                    const rep2 = readReportResult(rep);
                    if (!rep2.ok) throw new ApiError(rep2.error || 'report_rejected', rep2.error || 'ditolak');
                    log(`Order #${order.id} dilaporkan pada percobaan ulang #${attempt}.`);
                    appendJournal({ ts: new Date().toISOString(), order_id: order.id, account: account.username, state: 'reported', status: rep2.status });
                    done++;
                    reported = true;
                    await noteLikeSettled(account, service);
                  } catch (e2) {
                    log(`Percobaan ulang #${attempt} gagal: ${e2.code || ''} ${e2.message}`);
                    lastError = e2.code || String(e2.message).split('\n')[0];
                  }
                }
                if (!reported) {
                  log(`Order #${order.id} belum terlapor setelah 3 percobaan. Biarkan dipegang; cek dashboard.`);
                  logUnreported({ orderId: order.id, account: account.username, code: lastError });
                }
              }
            }

            if (done < MAX_ORDERS) {
              const gap = jittered((service.delay || 15) * 1000 * DELAY_MULT);
              log(`Jeda ${Math.round(gap / 1000)} dtk sebelum order berikut.`);
              await sleep(gap);
            }
          }
        }
      }
    }

    // Dokumen: empty pada /getOrders mengunci SELURUH key; empty pada /getOrder
    // hanya mengunci akun itu. Untuk fleet kecil, single lebih jarang mengunci.
    const useBatch = process.env.PRSOCIAL_MODE === 'batch';

    if (!WATCH) {
      await prepareAccount({ api, browser, accounts: workable });
      await (useBatch ? runBatchPass() : runPass());
    } else {
      // Penghitung, bukan batas atas loop: WATCH_CYCLES bisa Infinity dan
      // membandingkan dengan Infinity tidak pernah berhenti dengan benar.
      const cycleLimit = WATCH_CYCLES === Infinity ? 'tanpa batas' : WATCH_CYCLES;
      for (let cycle = 1; cycleLimit === 'tanpa batas' || cycle <= cycleLimit; cycle++) {
        const before = done;
        try {
          await prepareAccount({ api, browser, accounts: workable });
          await (useBatch ? runBatchPass() : runPass());
        } catch (e) {
          // Satu putaran gagal bukan alasan menghentikan runner: penyebab
          // umumnya transien (halaman lambat, koneksi putus). Sesi mati
          // dikecualikan karena mengulanginya hanya menghasilkan galat sama.
          if (String(e.message).includes('Sesi Instagram butuh perhatian')) {
            log(`Putaran ${cycle} dihentikan: ${e.message}`);
            log('Run watch dihentikan karena sesi Instagram butuh perhatian. Jalankan: node runner.mjs --login');
            throw e;
          }
          log(`Putaran ${cycle} gagal: ${String(e.message).split('\n')[0]}. Lanjut putaran berikutnya.`);
        }
        if (done > before) log(`Putaran ${cycle}: ${done - before} order dilaporkan.`);
        if (done >= MAX_ORDERS) break;
        // Ikuti backoff terpanjang yang tersisa, bukan jeda tetap: polling rapat
        // memperpanjang flood di sisi server.
        const now = Date.now();
        let longest = 0;
        for (const until of cooldownUntil.values()) longest = Math.max(longest, until - now);
        const base = envNumber('PRSOCIAL_WATCH_DELAY', 90) * 1000;
        const waitMs = Math.max(base, Math.min(longest, BACKOFF_MAX_MS));
        log(`Putaran ${cycle} selesai. Menunggu ${Math.round(waitMs / 1000)} dtk (backoff terpanjang) lalu coba lagi (maks ${cycleLimit} putaran).`);
        await sleep(waitMs);
      }
    }

    if (process.env.PRSOCIAL_MAX_ORDERS) log(`Batas order: ${MAX_ORDERS === Infinity ? 'tanpa batas' : MAX_ORDERS}`);
    log(`Selesai. Dilaporkan: ${done}. Dilewati: ${skipped}.`);
    // Penanda hasil supaya bisa diperiksa otomatis tanpa membaca seluruh log.
    if (done > 0) {
      log(`HASIL: SUKSES ${done} task untuk @${sessionUser}.`);
    } else {
      log('HASIL: TIDAK ADA TASK yang berhasil diselesaikan.');
    }
  } finally {
    await browser.close();
    await apiCtx.dispose().catch(() => {});
  }
}

// Jalankan hanya saat dieksekusi langsung, supaya test bisa mengimpor parseTarget.
if (process.argv[1] && import.meta.url === `file://${process.argv[1]}`) {
  main().catch((e) => {
    console.error('Runner berhenti:', e.message);
    process.exit(1);
  });
}
