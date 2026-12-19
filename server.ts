// Proxy server lokal (Node): front-end calls /api/* -> forwarded to https://api.pr.social/api/v1/*
// API key disimpan di environment variable PRSOCIAL_API_KEY (file .env, jangan di-commit).
// Token ditambahkan di server ini, jadi browser tidak pernah melihat key.
// Login memakai key yang sama seperti di worker.ts: POST /login menukar key dengan cookie
// sesi HttpOnly bertanda tangan HMAC, berlaku 24 jam. Server lokal hanya bind 127.0.0.1,
// jadi rate limit login hanya dipasang di Worker, bukan di sini.
import { createServer } from 'node:http';
import type { IncomingMessage } from 'node:http';
import { readFileSync } from 'node:fs';
import { Readable } from 'node:stream';
import {
  BRIDGE_MAX_BODY_BYTES,
  bridgeStatus,
  initialBridgeState,
  pollBridge,
  startBridge,
  stopBridge,
} from './bridge-core.ts';

function loadEnv(): void {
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

const UPSTREAM = 'https://api.pr.social/api/v1';
const PORT = Number(process.env.PORT) || 3000;
const API_KEY = process.env.PRSOCIAL_API_KEY;
const SESSION_TTL_SECONDS = 24 * 60 * 60;
const COOKIE_NAME = 'prs_session';
const MAX_PROXY_BODY_BYTES = 1048576;
let bridgeState = initialBridgeState();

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

function safeNext(value: string | null): string {
  if (!value || !value.startsWith('/') || value.startsWith('//') || value.includes('\\')) return '/';
  if (/[\u0000-\u0020\u007f]/.test(value)) return '/';
  const path = value.split('?')[0].toLowerCase();
  if (path === '/login' || path === '/login/' || path === '/logout' || path === '/logout/') return '/';
  return value;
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

async function handleBridge(req: Request, pathname: string, authed: boolean): Promise<Response> {
  if (pathname === '/bridge/poll') {
    if (!API_KEY || !hasBridgeToken(req, API_KEY)) {
      return json({ ok: false, error: 'unauthorized', message: 'Token bridge tidak valid.' }, 401);
    }
    if (req.method !== 'POST') return json({ ok: false, error: 'method_not_allowed', message: 'Metode tidak diizinkan.' }, 405);
    const body = await readBridgeBody(req);
    if (body === null) return json({ ok: false, error: 'payload_too_large', message: 'Body permintaan melebihi batas 64 KiB.' }, 413);
    let payload: unknown = null;
    try {
      payload = JSON.parse(body);
    } catch {}
    return json(pollBridge(bridgeState, payload, Date.now()), 200);
  }

  if (!authed) {
    return json({ error: 'unauthorized', message: 'Login diperlukan. Buka /login untuk masuk dengan API key.' }, 401);
  }

  if (pathname === '/bridge/status') {
    if (req.method !== 'GET') return json({ ok: false, error: 'method_not_allowed', message: 'Metode tidak diizinkan.' }, 405);
    return json(bridgeStatus(bridgeState, Date.now()), 200);
  }

  if (pathname === '/bridge/start') {
    if (req.method !== 'POST') return json({ ok: false, error: 'method_not_allowed', message: 'Metode tidak diizinkan.' }, 405);
    const body = await readBridgeBody(req);
    if (body === null) return json({ ok: false, error: 'payload_too_large', message: 'Body permintaan melebihi batas 64 KiB.' }, 413);
    let target: unknown = null;
    try {
      const parsed = JSON.parse(body);
      if (parsed !== null && typeof parsed === 'object') {
        if ('accounts' in parsed) target = parsed.accounts;
        else if ('account' in parsed) target = parsed.account;
      }
    } catch {}
    const result = startBridge(bridgeState, target, Date.now());
    return json(result.body, result.status);
  }

  if (pathname === '/bridge/stop') {
    if (req.method !== 'POST') return json({ ok: false, error: 'method_not_allowed', message: 'Metode tidak diizinkan.' }, 405);
    const result = stopBridge(bridgeState, Date.now());
    return json(result.body, result.status);
  }

  return json({ ok: false, error: 'not_found', message: 'Endpoint bridge tidak ditemukan.' }, 404);
}

async function handleRequest(req: Request): Promise<Response> {
    const url = new URL(req.url);

    if (url.pathname === '/login' && req.method === 'GET') {
      const next = safeNext(url.searchParams.get('next'));
      if (API_KEY && (await hasValidSession(req, API_KEY))) {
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
      if (!API_KEY) {
        return new Response(loginPage('Server belum dikonfigurasi: PRSOCIAL_API_KEY belum diatur di .env.', '/'), {
          status: 500,
          headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' },
        });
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
      const [submittedHash, expectedHash] = await Promise.all([sha256Hex(submitted), sha256Hex(API_KEY)]);
      if (!submitted || !constantTimeEqual(submittedHash, expectedHash)) {
        return new Response(loginPage('API key tidak valid.', next), {
          status: 401,
          headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer', 'X-Content-Type-Options': 'nosniff' },
        });
      }
      const secure = url.protocol === 'https:' ? '; Secure' : '';
      const cookie = `${COOKIE_NAME}=${await sessionToken(API_KEY)}; Path=/; Max-Age=${SESSION_TTL_SECONDS}; HttpOnly${secure}; SameSite=Lax`;
      return new Response(null, { status: 303, headers: { Location: next, 'Set-Cookie': cookie } });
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

    const authed = API_KEY ? await hasValidSession(req, API_KEY) : false;

    if (url.pathname === '/bridge/status' || url.pathname === '/bridge/start' || url.pathname === '/bridge/stop' || url.pathname === '/bridge/poll') {
      return handleBridge(req, url.pathname, authed);
    }

    if (url.pathname.startsWith('/api/v1/')) {
      if (!API_KEY) {
        return json(
          { error: 'server_not_configured', message: 'PRSOCIAL_API_KEY belum diatur. Salin .env.example menjadi .env lalu isi key Anda.' },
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
      upstreamUrl.searchParams.set('api_token', API_KEY);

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
      const file = readFileSync('./public/index.html');
      return new Response(file, { headers: { 'Content-Type': 'text/html', 'Cache-Control': 'no-store' } });
    }

    return new Response('Not found', { status: 404 });
}

function toFetchRequest(req: IncomingMessage): Request {
  const host = req.headers.host || `127.0.0.1:${PORT}`;
  const headers = new Headers();
  for (const [name, value] of Object.entries(req.headers)) {
    if (Array.isArray(value)) {
      for (const item of value) headers.append(name, item);
    } else if (value !== undefined) {
      headers.set(name, value);
    }
  }
  const method = req.method || 'GET';
  const init: RequestInit = { method, headers };
  if (method !== 'GET' && method !== 'HEAD') {
    init.body = Readable.toWeb(req) as BodyInit;
    (init as RequestInit & { duplex?: string }).duplex = 'half';
  }
  return new Request(`http://${host}${req.url || '/'}`, init);
}

const server = createServer(async (req, res) => {
  try {
    const response = await handleRequest(toFetchRequest(req));
    res.statusCode = response.status;
    response.headers.forEach((value, name) => res.setHeader(name, value));
    const cookies = typeof response.headers.getSetCookie === 'function' ? response.headers.getSetCookie() : [];
    if (cookies.length > 0) res.setHeader('Set-Cookie', cookies);
    res.end(Buffer.from(await response.arrayBuffer()));
  } catch {
    if (!res.headersSent) {
      res.statusCode = 500;
      res.setHeader('Content-Type', 'application/json');
    }
    res.end(JSON.stringify({ error: 'internal_error', message: 'Terjadi kesalahan internal pada server.' }));
  }
});

server.listen(PORT, '127.0.0.1', () => {
  console.log(`PR.SOCIAL dashboard running at http://127.0.0.1:${PORT}`);
  if (!API_KEY) console.log('WARNING: PRSOCIAL_API_KEY belum diatur, login dan panggilan API akan gagal.');
});
