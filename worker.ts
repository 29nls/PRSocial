// Worker Cloudflare: front-end memanggil /api/* -> diteruskan ke https://api.pr.social/api/v1/*
// Token ditambahkan di sini dari secret PRSOCIAL_API_KEY, browser tidak pernah melihat key.
// Login memakai key yang sama: key dikirim sekali ke /login, ditukar cookie sesi HttpOnly
// bertanda tangan HMAC (kunci HMAC adalah key itu sendiri), berlaku 24 jam.
// Rotasi key di PRSocial atau di secret Worker otomatis membatalkan semua sesi lama.
import {
  BRIDGE_MAX_BODY_BYTES,
  bridgeStatus,
  initialBridgeState,
  pollBridge,
  restoreBridgeState,
  startBridge,
  stopBridge,
} from './bridge-core.ts';
import type { BridgeStateData } from './bridge-core.ts';

const UPSTREAM = 'https://api.pr.social/api/v1';
const SESSION_TTL_SECONDS = 24 * 60 * 60;
const COOKIE_NAME = 'prs_session';
const MAX_PROXY_BODY_BYTES = 1048576;

interface DurableObjectStorageLike {
  get<T>(key: string): Promise<T | undefined>;
  put<T>(key: string, value: T): Promise<void>;
}

interface DurableObjectStateLike {
  storage: DurableObjectStorageLike;
  blockConcurrencyWhile<T>(fn: () => Promise<T>): Promise<T>;
}

interface DurableObjectStubLike {
  fetch(request: Request): Promise<Response>;
}

interface DurableObjectNamespaceLike {
  idFromName(name: string): unknown;
  get(id: unknown): DurableObjectStubLike;
}

interface Env {
  PRSOCIAL_API_KEY?: string;
  LOGIN_LIMIT?: { limit(opts: { key: string }): Promise<{ success: boolean }> };
  ASSETS: { fetch(request: Request): Promise<Response> };
  BRIDGE?: DurableObjectNamespaceLike;
}

const encoder = new TextEncoder();

function toHex(buffer: ArrayBuffer): string {
  return [...new Uint8Array(buffer)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

async function sha256Hex(text: string): Promise<string> {
  return toHex(await crypto.subtle.digest('SHA-256', encoder.encode(text)));
}

async function hmacHex(secret: string, message: string): Promise<string> {
  const key = await crypto.subtle.importKey('raw', encoder.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return toHex(await crypto.subtle.sign('HMAC', key, encoder.encode(message)));
}

// Perbandingan waktu tetap: loop berjalan sepanjang string terpanjang, tidak berhenti di beda pertama.
function constantTimeEqual(a: string, b: string): boolean {
  let diff = a.length ^ b.length;
  const len = Math.max(a.length, b.length);
  for (let i = 0; i < len; i++) {
    diff |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0);
  }
  return diff === 0;
}

async function sessionToken(apiKey: string): Promise<string> {
  const exp = Math.floor(Date.now() / 1000) + SESSION_TTL_SECONDS;
  const payload = `v1.${exp}`;
  return `${payload}.${await hmacHex(apiKey, payload)}`;
}

async function hasValidSession(req: Request, apiKey: string): Promise<boolean> {
  const header = req.headers.get('Cookie') || '';
  let token = '';
  for (const part of header.split(';')) {
    const [name, ...rest] = part.trim().split('=');
    if (name === COOKIE_NAME) token = rest.join('=').trim();
  }
  const [version, expText, sig] = token.split('.');
  if (version !== 'v1' || !expText || !sig) return false;
  const exp = Number(expText);
  if (!Number.isFinite(exp) || exp <= Math.floor(Date.now() / 1000)) return false;
  return constantTimeEqual(sig, await hmacHex(apiKey, `v1.${expText}`));
}

function esc(value: string): string {
  return value.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c] as string));
}

// Hanya path lokal yang aman dipakai sebagai tujuan setelah login. Tolak
// /login dan /logout agar tidak terjadi redirect loop setelah sesi dibuat.
function safeNext(value: string | null): string {
  if (!value || !value.startsWith('/') || value.startsWith('//') || value.includes('\\')) return '/';
  if (/[\u0000-\u0020\u007f]/.test(value)) return '/';
  const path = value.split('?')[0].toLowerCase();
  if (path === '/login' || path === '/login/' || path === '/logout' || path === '/logout/') return '/';
  return value;
}

function sessionCookie(value: string, req: Request): string {
  const secure = new URL(req.url).protocol === 'https:' ? '; Secure' : '';
  return `${COOKIE_NAME}=${value}; Path=/; Max-Age=${SESSION_TTL_SECONDS}; HttpOnly${secure}; SameSite=Lax`;
}

function loginPage(error: string, next: string): string {
  const html = `<!DOCTYPE html>
<html lang="id">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>Masuk: PR.SOCIAL Dashboard</title>
<style>
  :root{--bg:#f4f2ee;--panel:#ffffff;--text:#191919;--muted:#595959;--accent:#0a66c2;--accent-dark:#004182;--red:#b42318;--radius:8px;--shadow:0 0 0 1px rgba(0,0,0,.08),0 4px 4px rgba(0,0,0,.03)}
  *{margin:0;padding:0;box-sizing:border-box}
  body{background:var(--bg);color:var(--text);font-family:system-ui,-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Ubuntu,Oxygen,Cantarell,'Fira Sans','Droid Sans','Helvetica Neue',Arial,sans-serif;font-size:14px;line-height:1.45;min-height:100vh;display:flex;align-items:center;justify-content:center;padding:16px}
  .card{background:var(--panel);border:1px solid rgba(0,0,0,.08);border-radius:var(--radius);box-shadow:var(--shadow);padding:24px;max-width:400px;width:100%}
  .brand{display:flex;align-items:center;gap:8px;margin-bottom:16px}
  .brand-mark{width:34px;height:34px;border-radius:3px;background:var(--accent);color:#fff;display:flex;align-items:center;justify-content:center;font-size:14px;font-weight:700}
  .logo{font-size:18px;font-weight:600;letter-spacing:-.2px}
  h1{font-size:20px;line-height:24px;font-weight:600;margin-bottom:4px}
  .muted{color:var(--muted);font-size:13px}
  label{display:block;font-size:12px;line-height:15px;font-weight:600;color:rgba(0,0,0,.75);margin:16px 0 4px}
  input{width:100%;min-height:44px;background:#fff;border:1px solid rgba(0,0,0,.55);border-radius:4px;color:var(--text);padding:8px 12px;font-size:14px;font-family:inherit}
  input:focus-visible{outline:2px solid var(--accent);outline-offset:1px;border-color:var(--accent)}
  .btn{display:inline-flex;align-items:center;justify-content:center;width:100%;min-height:44px;background:var(--accent);color:#fff;border:none;border-radius:24px;padding:8px 20px;font-size:14px;font-weight:600;font-family:inherit;cursor:pointer;margin-top:16px}
  .btn:hover{background:var(--accent-dark)}
  .btn:focus-visible{outline:2px solid var(--accent);outline-offset:2px}
  .error{background:#fde8e8;color:var(--red);border-radius:4px;padding:10px 12px;font-size:13px;margin-top:16px}
  .note{font-size:13px;margin-top:16px}
</style>
</head>
<body>
<main class="card">
  <div class="brand"><span class="brand-mark" aria-hidden="true">pr</span><span class="logo">PR.SOCIAL</span></div>
  <h1>Masuk ke dashboard</h1>
  <p class="muted">Gunakan API key PRSocial Anda sebagai kata sandi. Sesi berlaku 24 jam.</p>
  ${error ? `<p class="error" role="alert">${esc(error)}</p>` : ''}
  <form method="post" action="/login">
    <input type="hidden" name="next" value="${esc(next)}">
    <label for="key">API key PRSocial</label>
    <input id="key" name="key" type="password" required autofocus autocomplete="current-password" aria-describedby="keyNote">
    <button class="btn" type="submit">Masuk</button>
  </form>
  <p class="note muted" id="keyNote">Key hanya diperiksa di server dan tidak disimpan di browser. Keluar kapan saja dari tombol Keluar di dashboard.</p>
</main>
</body>
</html>`;
  return html;
}

function json(body: unknown, status: number): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
  });
}

const BRIDGE_STORAGE_KEY = 'bridge-state';
const BRIDGE_DO_NAME = 'local-runner';

async function readBridgeBody(req: Request): Promise<string | null> {
  const declared = Number(req.headers.get('Content-Length') || 0);
  if (declared > BRIDGE_MAX_BODY_BYTES) return null;
  const bytes = await req.arrayBuffer();
  if (bytes.byteLength > BRIDGE_MAX_BODY_BYTES) return null;
  return new TextDecoder().decode(bytes);
}

function hasBridgeToken(req: Request, apiKey: string): boolean {
  const header = req.headers.get('Authorization') || '';
  if (!header.startsWith('Bearer ')) return false;
  const token = header.slice('Bearer '.length).trim();
  return token.length > 0 && constantTimeEqual(token, apiKey);
}

async function forwardToBridge(
  env: Env,
  path: string,
  method: string,
  body?: string,
): Promise<Response> {
  const stub = env.BRIDGE!.get(env.BRIDGE!.idFromName(BRIDGE_DO_NAME));
  const headers = new Headers();
  if (body !== undefined) headers.set('Content-Type', 'application/json');
  const res = await stub.fetch(new Request(`https://bridge.internal${path}`, { method, headers, body }));
  const text = await res.text();
  return new Response(text, {
    status: res.status,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
  });
}

async function handleBridge(req: Request, env: Env, pathname: string, apiKey: string | undefined, authed: boolean): Promise<Response> {
  if (pathname === '/bridge/poll') {
    if (!apiKey || !hasBridgeToken(req, apiKey)) {
      return json({ ok: false, error: 'unauthorized', message: 'Token bridge tidak valid.' }, 401);
    }
    if (req.method !== 'POST') return json({ ok: false, error: 'method_not_allowed', message: 'Metode tidak diizinkan.' }, 405);
    if (!env.BRIDGE) return json({ ok: false, error: 'bridge_not_configured', message: 'Binding bridge belum tersedia di Worker.' }, 503);
    const body = await readBridgeBody(req);
    if (body === null) return json({ ok: false, error: 'payload_too_large', message: 'Body permintaan melebihi batas 64 KiB.' }, 413);
    return forwardToBridge(env, '/poll', 'POST', body);
  }

  if (!authed) {
    return json({ error: 'unauthorized', message: 'Login diperlukan. Buka /login untuk masuk dengan API key.' }, 401);
  }

  if (pathname === '/bridge/status') {
    if (req.method !== 'GET') return json({ ok: false, error: 'method_not_allowed', message: 'Metode tidak diizinkan.' }, 405);
    if (!env.BRIDGE) return json({ ok: false, error: 'bridge_not_configured', message: 'Binding bridge belum tersedia di Worker.' }, 503);
    return forwardToBridge(env, '/status', 'GET');
  }

  if (pathname === '/bridge/start') {
    if (req.method !== 'POST') return json({ ok: false, error: 'method_not_allowed', message: 'Metode tidak diizinkan.' }, 405);
    if (!env.BRIDGE) return json({ ok: false, error: 'bridge_not_configured', message: 'Binding bridge belum tersedia di Worker.' }, 503);
    const body = await readBridgeBody(req);
    if (body === null) return json({ ok: false, error: 'payload_too_large', message: 'Body permintaan melebihi batas 64 KiB.' }, 413);
    return forwardToBridge(env, '/start', 'POST', body);
  }

  if (pathname === '/bridge/stop') {
    if (req.method !== 'POST') return json({ ok: false, error: 'method_not_allowed', message: 'Metode tidak diizinkan.' }, 405);
    if (!env.BRIDGE) return json({ ok: false, error: 'bridge_not_configured', message: 'Binding bridge belum tersedia di Worker.' }, 503);
    return forwardToBridge(env, '/stop', 'POST');
  }

  return json({ ok: false, error: 'not_found', message: 'Endpoint bridge tidak ditemukan.' }, 404);
}

export class BridgeState {
  storage: DurableObjectStorageLike;
  core: BridgeStateData = initialBridgeState();
  ready: Promise<void>;

  constructor(state: DurableObjectStateLike, _env: Env) {
    this.storage = state.storage;
    this.ready = state.blockConcurrencyWhile(async () => {
      const saved = await this.storage.get<BridgeStateData>(BRIDGE_STORAGE_KEY);
      this.core = restoreBridgeState(saved);
    });
  }

  async fetch(req: Request): Promise<Response> {
    await this.ready;
    const path = new URL(req.url).pathname;
    const now = Date.now();

    if (path === '/status' && req.method === 'GET') {
      return json(bridgeStatus(this.core, now), 200);
    }
    if (path === '/start' && req.method === 'POST') {
      const parsed = await req.json().catch(() => null);
      let target: unknown = null;
      if (parsed && typeof parsed === 'object') {
        if ('accounts' in parsed) target = parsed.accounts;
        else if ('account' in parsed) target = parsed.account;
      }
      const result = startBridge(this.core, target, now);
      if (result.body.ok) await this.storage.put(BRIDGE_STORAGE_KEY, this.core);
      return json(result.body, result.status);
    }
    if (path === '/stop' && req.method === 'POST') {
      const result = stopBridge(this.core, now);
      if (result.body.ok) await this.storage.put(BRIDGE_STORAGE_KEY, this.core);
      return json(result.body, result.status);
    }
    if (path === '/poll' && req.method === 'POST') {
      const parsed = await req.json().catch(() => null);
      const result = pollBridge(this.core, parsed, now);
      await this.storage.put(BRIDGE_STORAGE_KEY, this.core);
      return json(result, 200);
    }
    return json({ ok: false, error: 'not_found', message: 'Endpoint bridge tidak ditemukan.' }, 404);
  }
}

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    const url = new URL(req.url);
    const apiKey = env.PRSOCIAL_API_KEY;

    if (url.pathname === '/login' && req.method === 'GET') {
      const next = safeNext(url.searchParams.get('next'));
      if (apiKey && (await hasValidSession(req, apiKey))) {
        return new Response(null, { status: 303, headers: { Location: next } });
      }
      return new Response(loginPage('', next), {
        headers: {
          'Content-Type': 'text/html; charset=utf-8',
          'Cache-Control': 'no-store',
          'Referrer-Policy': 'no-referrer',
          'X-Content-Type-Options': 'nosniff',
        },
      });
    }

    if (url.pathname === '/login' && req.method === 'POST') {
      if (!apiKey) {
        return new Response(loginPage('Server belum dikonfigurasi: secret PRSOCIAL_API_KEY belum diatur di Worker.', '/'), {
          status: 500,
          headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' },
        });
      }
      if (env.LOGIN_LIMIT) {
        const ip = req.headers.get('CF-Connecting-IP') || 'unknown';
        const { success } = await env.LOGIN_LIMIT.limit({ key: ip });
        if (!success) {
          return new Response(loginPage('Terlalu banyak percobaan masuk. Coba lagi nanti.', '/'), {
            status: 429,
            headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'Retry-After': '60', 'Referrer-Policy': 'no-referrer', 'X-Content-Type-Options': 'nosniff' },
          });
        }
      }
      let submitted = '';
      let next = '/';
      try {
        const form = await req.formData();
        submitted = String(form.get('key') ?? '');
        next = safeNext(String(form.get('next') ?? '/'));
      } catch {
        submitted = '';
      }
      const [submittedHash, expectedHash] = await Promise.all([sha256Hex(submitted), sha256Hex(apiKey)]);
      if (!submitted || !constantTimeEqual(submittedHash, expectedHash)) {
        return new Response(loginPage('API key tidak valid.', next), {
          status: 401,
          headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer', 'X-Content-Type-Options': 'nosniff' },
        });
      }
      return new Response(null, {
        status: 303,
        headers: { Location: next, 'Set-Cookie': sessionCookie(await sessionToken(apiKey), req) },
      });
    }

    if (url.pathname === '/logout') {
      if (req.method !== 'POST') return new Response('Method not allowed', { status: 405 });
      const secure = url.protocol === 'https:' ? '; Secure' : '';
      return new Response(null, {
        status: 303,
        headers: {
          Location: '/login',
          'Set-Cookie': `${COOKIE_NAME}=; Path=/; Max-Age=0; Expires=Thu, 01 Jan 1970 00:00:00 GMT; HttpOnly${secure}; SameSite=Lax`,
        },
      });
    }

    const authed = apiKey ? await hasValidSession(req, apiKey) : false;

    if (url.pathname === '/bridge/status' || url.pathname === '/bridge/start' || url.pathname === '/bridge/stop' || url.pathname === '/bridge/poll') {
      return handleBridge(req, env, url.pathname, apiKey, authed);
    }

    if (url.pathname.startsWith('/api/v1/')) {
      if (!apiKey) {
        return json(
          { error: 'server_not_configured', message: 'PRSOCIAL_API_KEY belum diatur di Worker. Pasang secret dengan wrangler secret put PRSOCIAL_API_KEY.' },
          500,
        );
      }
      if (!authed) {
        return json({ error: 'unauthorized', message: 'Login diperlukan. Buka /login untuk masuk dengan API key.' }, 401);
      }
      const upstreamUrl = new URL(UPSTREAM + url.pathname.slice('/api/v1'.length));
      for (const [k, v] of url.searchParams) {
        if (k !== 'api_token') upstreamUrl.searchParams.set(k, v);
      }
      upstreamUrl.searchParams.set('api_token', apiKey);

      const declaredLength = Number(req.headers.get('Content-Length') || 0);
      if (declaredLength > MAX_PROXY_BODY_BYTES) {
        return json({ error: 'payload_too_large', message: 'Body permintaan melebihi batas 1 MiB.' }, 413);
      }

      const init: RequestInit = { method: req.method, headers: { 'Content-Type': 'application/json' }, signal: AbortSignal.timeout(20000) };
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        const bodyBytes = await req.arrayBuffer();
        if (bodyBytes.byteLength > MAX_PROXY_BODY_BYTES) {
          return json({ error: 'payload_too_large', message: 'Body permintaan melebihi batas 1 MiB.' }, 413);
        }
        init.body = new TextDecoder().decode(bodyBytes);
      }
      let res: Response;
      try {
        res = await fetch(upstreamUrl, init);
      } catch {
        return json({ error: 'upstream_unreachable', message: 'Server PR.SOCIAL tidak dapat dihubungi. Coba lagi.' }, 502);
      }
      const text = await res.text();
      return new Response(text, { status: res.status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } });
    }

    if (url.pathname === '/' || url.pathname === '/index.html') {
      if (!authed) {
        return new Response(null, { status: 302, headers: { Location: '/login?next=%2F' } });
      }
      const asset = await env.ASSETS.fetch(req);
      const headers = new Headers(asset.headers);
      headers.set('Cache-Control', 'no-store');
      return new Response(asset.body, { status: asset.status, headers });
    }

    return new Response('Not found', { status: 404 });
  },
};
