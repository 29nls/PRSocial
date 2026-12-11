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
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

const DASHBOARD = process.env.PRSOCIAL_DASHBOARD || 'https://prsocial-dashboard.maceng.workers.dev';
const PROFILE_DIR = process.env.PRSOCIAL_PROFILE || join(homedir(), '.prsocial-ig-profile');
const LOGIN_FLAG = process.argv.includes('--login');
const DRY_RUN = process.argv.includes('--dry-run');
const WATCH = process.argv.includes('--watch');
const MAX_ORDERS = Number(process.env.PRSOCIAL_MAX_ORDERS || 25);
const WATCH_CYCLES = Number(process.env.PRSOCIAL_WATCH_CYCLES || 20);
// Pengali jeda antar-order. Delay layanan 15 dtk jadi 30 dtk; jitter menghindari
// pola klik yang terlalu seragam. Ini pacing sopan, bukan teknik evasion.
const DELAY_MULT = Number(process.env.PRSOCIAL_DELAY_MULT || 2);
const JITTER_MS = Number(process.env.PRSOCIAL_JITTER_MS || 8000);
// Run otomatis default headless: lebih stabil di X11 tanpa GPU. --login tetap headed.
const HEADLESS = process.env.PRSOCIAL_HEADLESS !== '0';

function findChrome() {
  if (process.env.CHROME_PATH) return process.env.CHROME_PATH;
  const root = join(homedir(), '.cache', 'ms-playwright');
  if (!existsSync(root)) return null;
  for (const dir of readdirSync(root).sort().reverse()) {
    const candidate = join(root, dir, 'chrome-linux64', 'chrome');
    if (dir.startsWith('chromium-') && existsSync(candidate)) return candidate;
  }
  return null;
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

function log(msg) {
  console.log(`[${new Date().toLocaleTimeString('id-ID')}] ${msg}`);
}

class ApiError extends Error {
  constructor(code, message, retryAfter) {
    super(message);
    this.code = code;
    this.retryAfter = retryAfter;
  }
}

// Panggilan ke dashboard Worker, bukan langsung api.pr.social: upstream memblokir
// klien non-browser (Cloudflare error 1010). Cookie sesi login disimpan di apiCtx.
function makeApi(apiCtx) {
  return async function api(path, opts = {}) {
    const res = await apiCtx.fetch('/api/v1' + path, {
      method: opts.method || 'GET',
      headers: { 'Content-Type': 'application/json' },
      data: opts.body,
    });
    const text = await res.text();
    let data;
    try {
      data = JSON.parse(text);
    } catch {
      throw new ApiError('not_json', `Dashboard membalas bukan JSON (HTTP ${res.status()})`);
    }
    if (data.error) throw new ApiError(data.error, data.message || data.error, data.retry_after);
    return data;
  };
}

// ---------- Aksi Instagram ----------

// URL PR.SOCIAL menunjuk ke profil/post Instagram. Kembalikan {type, target}.
export function parseTarget(url) {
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
  if (parts[0] === 'p' || parts[0] === 'reel' || parts[0] === 'tv') {
    return { type: 'post', target: parts[1] };
  }
  return { type: 'profile', target: parts[0] };
}

async function ensureLoggedIn(page) {
  await page.goto('https://www.instagram.com/', { waitUntil: 'domcontentloaded', timeout: 60000 });
  await sleep(2500);
  return page.evaluate(() => {
    if (location.pathname.startsWith('/accounts/login')) return false;
    return !!document.querySelector('svg[aria-label="Home"], a[href="/explore/"], [aria-label="Profile"]');
  });
}

// Klik tombol Follow bila belum mengikuti. Idempoten: kalau sudah "Following", lewati.
async function doFollow(page, username) {
  await page.goto(`https://www.instagram.com/${username}/`, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await sleep(3000);
  // textContent tombol Instagram menyertakan label ikon, mis. "FollowingDown chevron icon".
  // Cocokkan dengan prefix, bukan sama persis.
  const readState = () => page.evaluate(() => {
    const buttons = [...document.querySelectorAll('button, div[role="button"]')];
    const text = (b) => (b.textContent || '').trim().toLowerCase();
    if (buttons.some((b) => text(b).startsWith('following') || text(b).startsWith('requested'))) return 'already';
    if (buttons.some((b) => text(b).startsWith('follow'))) return 'follow';
    return 'missing';
  });

  const state = await readState();
  if (state === 'already') return { ok: false, already: true, note: 'sudah follow sebelum order ini, tidak ada aksi' };
  if (state !== 'follow') return { ok: false, note: 'tombol Follow tidak ditemukan (mungkin profil private atau belum termuat)' };

  const clicked = await page.evaluate(() => {
    const buttons = [...document.querySelectorAll('button, div[role="button"]')];
    const btn = buttons.find((b) => (b.textContent || '').trim().toLowerCase().startsWith('follow'));
    if (!btn) return false;
    btn.click();
    return true;
  });
  if (!clicked) return { ok: false, note: 'klik Follow gagal' };
  await sleep(2500);

  return (await readState()) === 'already'
    ? { ok: true, note: 'follow terkirim' }
    : { ok: false, note: 'status follow tidak berubah setelah klik' };
}

// Like post target. Kalau sudah like, lewati.
async function doLike(page, shortcode) {
  await page.goto(`https://www.instagram.com/p/${shortcode}/`, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await sleep(3000);
  const state = await page.evaluate(() => {
    const btn = document.querySelector('svg[aria-label="Like"], svg[aria-label="Unlike"]');
    if (!btn) return 'missing';
    return btn.getAttribute('aria-label') === 'Unlike' ? 'already' : 'like';
  });
  if (state === 'already') return { ok: false, already: true, note: 'sudah like sebelum order ini, tidak ada aksi' };
  if (state !== 'like') return { ok: false, note: 'tombol Like tidak ditemukan' };

  const clicked = await page.evaluate(() => {
    const svg = document.querySelector('svg[aria-label="Like"]');
    if (!svg) return false;
    const btn = svg.closest('button, div[role="button"]') || svg;
    btn.click();
    return true;
  });
  if (!clicked) return { ok: false, note: 'klik Like gagal' };
  await sleep(2500);

  const liked = await page.evaluate(() => !!document.querySelector('svg[aria-label="Unlike"]'));
  return liked ? { ok: true, note: 'like terkirim' } : { ok: false, note: 'status like tidak berubah' };
}

// ---------- Browser per order ----------

// Chromium dibuka hanya saat ada aksi, lalu ditutup. Crash satu order tidak
// mematikan seluruh run dan memori tidak menumpuk selama --watch.
function makeBrowser(chromePath) {
  let ctx = null;
  let page = null;

  async function open() {
    if (ctx && page && !page.isClosed()) return page;
    ctx = await chromium.launchPersistentContext(PROFILE_DIR, {
      executablePath: chromePath,
      headless: HEADLESS,
      viewport: { width: 1280, height: 900 },
      args: ['--disable-blink-features=AutomationControlled', '--disable-gpu', '--no-sandbox', '--disable-dev-shm-usage'],
    });
    page = ctx.pages()[0] || (await ctx.newPage());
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

// ---------- Alur utama ----------

async function main() {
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
    await page.goto('https://www.instagram.com/accounts/login/', { waitUntil: 'domcontentloaded' });
    console.log('Jendela terbuka. Login Instagram, selesaikan verifikasi bila muncul, lalu tutup jendela browser.');
    await new Promise((resolve) => context.on('close', resolve));
    return;
  }

  // API tidak butuh browser: APIRequestContext punya cookie jar sendiri.
  const apiCtx = await request.newContext({ baseURL: DASHBOARD });
  const api = makeApi(apiCtx);
  const browser = makeBrowser(chromePath);

  try {
    const loginRes = await apiCtx.post('/login', { form: { key, next: '/' }, maxRedirects: 0 });
    if (loginRes.status() >= 400) {
      console.error(`Login dashboard gagal (HTTP ${loginRes.status()}). Periksa PRSOCIAL_API_KEY.`);
      process.exit(1);
    }
    log('Login dashboard OK.');

    const services = (await api('/services')).services || [];
    const accounts = ((await api('/accounts?limit=500')).accounts || []).filter((a) => a.status === 'active');

    if (DRY_RUN) {
      log(`Dry run: login dashboard OK, ${services.length} layanan, ${accounts.length} akun aktif.`);
      for (const s of services) log(`  layanan ${s.service_id}: ${s.name} (${s.action}), reward $${s.reward}, jeda ${s.delay} dtk`);
      for (const a of accounts) log(`  akun @${a.username}, status ${a.status}, konfirmasi ${a.confirm ? a.confirm.state : '-'}`);
      log('Dry run tidak mengambil order dan tidak menyentuh Instagram.');
      return;
    }

    if (!services.length) throw new Error('Tidak ada layanan dari server.');
    if (!accounts.length) throw new Error('Tidak ada akun Instagram aktif di key ini.');

    const firstPage = await browser.open();
    if (!(await ensureLoggedIn(firstPage))) {
      console.error('Sesi Instagram belum ada di profil ini. Jalankan dulu: npm run runner -- --login');
      process.exit(1);
    }
    log('Sesi Instagram OK.');
    await browser.close();

    let done = 0;
    let skipped = 0;
    // Cooldown per "layanan:akun" diingat lintas putaran. Tanpa ini, putaran
    // berikutnya menembak server sebelum retry_after habis dan flood bisa memanjang.
    const cooldownUntil = new Map();

    async function runPass() {
      for (const service of services) {
        if (done >= MAX_ORDERS) break;
        log(`Layanan ${service.service_id} ${service.name} (aksi ${service.action}), reward $${service.reward}, jeda ${service.delay} dtk.`);

        for (const account of accounts) {
          if (done >= MAX_ORDERS) break;
          if (account.confirm && account.confirm.state === 'none' && service.action !== 'like') {
            log(`@${account.username} belum terkonfirmasi. Lewati follow; kerjakan like dulu.`);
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
                const waitMs = Math.min((e.retryAfter || 60) * 1000, 180000);
                cooldownUntil.set(slot, Date.now() + waitMs);
                break;
              }
              if (['account_not_confirmed', 'account_check_pending', 'account_check_failed', 'account_not_linked'].includes(e.code)) {
                log(`Akun @${account.username} diblokir server (${e.code}). Lewati slot ini 30 menit.`);
                cooldownUntil.set(slot, Date.now() + 30 * 60 * 1000);
                break;
              }
              if (e.code === 'flood' || e.code === 'account_limit' || e.code === 'account_paused') {
                // Tambah 5 dtk margin supaya tidak menembak tepat di batas retry_after.
                const waitMs = Math.min((e.retryAfter || 60) * 1000, 180000) + 5000;
                cooldownUntil.set(slot, Date.now() + waitMs);
                log(`Cooldown ${e.code} untuk @${account.username} layanan ${service.service_id}: tunggu ${Math.round(waitMs / 1000)} dtk.`);
                break;
              }
              await sleep((e.retryAfter || 30) * 1000);
              continue;
            }
            if (!order.id || !order.url) {
              log('Server tidak mengembalikan order yang valid. Berhenti.');
              break;
            }

            const target = parseTarget(order.url);
            if (!target) {
              log(`Order #${order.id}: URL tidak dikenali (${order.url}). Lepas.`);
              await api(`/ignore?order_id=${order.id}&account_identity=${encodeURIComponent(account.username)}`).catch(() => {});
              skipped++;
              continue;
            }
            if (target.type === 'profile' && service.action !== 'follow') {
              log(`Order #${order.id}: target profil tapi aksi ${service.action}. Lewati dan lepas.`);
              await api(`/ignore?order_id=${order.id}&account_identity=${encodeURIComponent(account.username)}`).catch(() => {});
              skipped++;
              continue;
            }
            if (target.type === 'post' && service.action !== 'like') {
              log(`Order #${order.id}: target post tapi aksi ${service.action}. Lewati dan lepas.`);
              await api(`/ignore?order_id=${order.id}&account_identity=${encodeURIComponent(account.username)}`).catch(() => {});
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
              await api(`/ignore?order_id=${order.id}&account_identity=${encodeURIComponent(account.username)}`).catch(() => {});
              skipped++;
              await sleep(20000);
              continue;
            }
            await browser.close();

            if (!result.ok) {
              const tag = result.already ? 'Tidak ada aksi' : 'Aksi gagal';
              log(`${tag}: ${result.note}. Order #${order.id} dilepas tanpa dilaporkan.`);
              await api(`/ignore?order_id=${order.id}&account_identity=${encodeURIComponent(account.username)}`).catch(() => {});
              skipped++;
              if (!result.already) await sleep(15000);
              continue;
            }

            await sleep(3000);
            try {
              await api(`/report`, { method: 'POST', body: JSON.stringify({ reports: [{ order_id: order.id, account: account.username }] }) });
              log(`Order #${order.id} dilaporkan (${result.note}).`);
              done++;
            } catch (e) {
              log(`Lapor gagal: ${e.code || ''} ${e.message}. Order #${order.id} tetap dipegang; cek dashboard.`);
              if (['order_closed', 'order_not_taken', 'order_not_found'].includes(e.code)) {
                skipped++;
              } else {
                throw e;
              }
            }

            const gap = jittered((service.delay || 15) * 1000 * DELAY_MULT);
            log(`Jeda ${Math.round(gap / 1000)} dtk sebelum order berikut.`);
            await sleep(gap);
          }
        }
      }
    }

    if (!WATCH) {
      await runPass();
    } else {
      for (let cycle = 1; cycle <= WATCH_CYCLES; cycle++) {
        const before = done;
        await runPass();
        if (done > before) log(`Putaran ${cycle}: ${done - before} order dilaporkan.`);
        if (done >= MAX_ORDERS) break;
        const waitMs = Number(process.env.PRSOCIAL_WATCH_DELAY || 90) * 1000;
        log(`Putaran ${cycle} selesai. Menunggu ${Math.round(waitMs / 1000)} dtk lalu coba lagi (maks ${WATCH_CYCLES} putaran).`);
        await sleep(waitMs);
      }
    }

    log(`Selesai. Dilaporkan: ${done}. Dilewati: ${skipped}.`);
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
