// Login Instagram sekali pakai ke profil persisten terpisah.
// Username/password dibaca dari env IG_USER/IG_PASS, tidak dicetak, tidak ditulis ke file.
import { chromium } from 'playwright-core';
import { existsSync, readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

const user = process.env.IG_USER || '';
const pass = process.env.IG_PASS || '';
const profile = process.env.IG_PROFILE || join(homedir(), '.prsocial-ig-profile');
if (!user || !pass) { console.error('IG_USER/IG_PASS kosong'); process.exit(1); }

const root = join(homedir(), '.cache', 'ms-playwright');
let chromePath = null;
for (const dir of readdirSync(root).sort().reverse()) {
  const cand = join(root, dir, 'chrome-linux64', 'chrome');
  if (dir.startsWith('chromium-') && existsSync(cand)) { chromePath = cand; break; }
}
if (!chromePath) { console.error('chromium tidak ditemukan'); process.exit(1); }

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const ctx = await chromium.launchPersistentContext(profile, {
  executablePath: chromePath,
  headless: process.env.IG_HEADLESS !== '0',
  viewport: { width: 1280, height: 900 },
  args: ['--disable-blink-features=AutomationControlled', '--disable-gpu', '--no-sandbox', '--disable-dev-shm-usage'],
});
const page = ctx.pages()[0] || (await ctx.newPage());

async function clickText(patterns) {
  return page.evaluate((pats) => {
    const els = [...document.querySelectorAll('button, div[role="button"], a')];
    const el = els.find((e) => pats.some((p) => new RegExp(p, 'i').test((e.innerText || '').trim())));
    if (el) { el.click(); return (el.innerText || '').trim(); }
    return null;
  }, patterns);
}

try {
  await page.goto('https://www.instagram.com/accounts/login/', { waitUntil: 'domcontentloaded', timeout: 60000 });
  await sleep(3000);
  // Form login IG saat ini: input name=email / name=pass, submit berupa input.
  await page.fill('input[name="email"]', user);
  await page.fill('input[name="pass"]', pass);
  await sleep(1500);
  const clickedSubmit = await page.evaluate(() => {
    const s = document.querySelector('input[type="submit"]');
    if (s) { s.click(); return 'input-submit'; }
    const b = [...document.querySelectorAll('button, div[role="button"]')].find((e) => /log in/i.test(e.innerText || ''));
    if (b) { b.click(); return 'button'; }
    return null;
  });
  console.log('submit:', clickedSubmit);
  if (!clickedSubmit) await page.keyboard.press('Enter');
  // Polling sampai 5 menit: login headed bisa berhenti di reCAPTCHA/checkpoint
  // yang diselesaikan manual dari desktop, atau dialog pasca-login.
  const detectUser = () => page.evaluate(() => {
    const link = [...document.querySelectorAll('a[href^="/"]')]
      .map((a) => a.getAttribute('href'))
      .find((h) => h && h.split('/').filter(Boolean).length === 1 && !['reels', 'explore', 'popular', 'direct', 'accounts'].includes(h.split('/').filter(Boolean)[0]));
    return link ? link.split('/').filter(Boolean)[0] : null;
  }).catch(() => null);
  let polledUser = null;
  for (let i = 0; i < 60 && !polledUser; i++) {
    await sleep(5000);
    for (const pats of [['^save$', 'simpan'], ['^not now$', 'nanti saja', 'skip']]) {
      const clicked = await clickText(pats).catch(() => null);
      if (clicked) { console.log('dialog:', clicked); await sleep(2000); }
    }
    polledUser = await detectUser();
    console.log(`poll ${i + 1}: url=${page.url().split('?')[0]} user=${polledUser || '-'}`);
  }
  console.log('URL sesudah login:', page.url());
  const body = await page.evaluate(() => (document.body?.innerText || '').slice(0, 500).replace(/\n+/g, ' | '));
  console.log('TEKS:', body);

  // Verifikasi sesi: halaman edit profil memuat link profil sendiri.
  await page.goto('https://www.instagram.com/accounts/edit/', { waitUntil: 'domcontentloaded', timeout: 60000 });
  await sleep(4000);
  const detected = await page.evaluate(() => {
    const link = [...document.querySelectorAll('a[href^="/"]')]
      .map((a) => a.getAttribute('href'))
      .find((h) => h && h.split('/').filter(Boolean).length === 1 && !['reels', 'explore', 'popular', 'direct', 'accounts'].includes(h.split('/').filter(Boolean)[0]));
    return link ? link.split('/').filter(Boolean)[0] : null;
  });
  console.log('TERDETEKSI:', detected || '(tidak terbaca)');
  console.log(detected && detected.toLowerCase() === user.toLowerCase() ? 'LOGIN_OK' : 'LOGIN_BELUM_OK');
} catch (e) {
  console.log('login gagal:', String(e.message).split('\n')[0]);
  console.log('URL terakhir:', page.url());
} finally {
  await ctx.close().catch(() => {});
}
