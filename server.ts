// Proxy server: front-end calls /api/* -> forwarded to https://api.pr.social/api/v1/*
// API key disimpan di environment variable PRSOCIAL_API_KEY (file .env, jangan di-commit).
// Token ditambahkan di server ini, jadi browser tidak pernah melihat key.
const UPSTREAM = 'https://api.pr.social/api/v1';
const PORT = 3000;
const API_KEY = process.env.PRSOCIAL_API_KEY;

const server = Bun.serve({
  hostname: '127.0.0.1',
  port: PORT,
  async fetch(req) {
    const url = new URL(req.url);

    if (url.pathname.startsWith('/api/v1/')) {
      if (!API_KEY) {
        return new Response(
          JSON.stringify({ error: 'server_not_configured', message: 'PRSOCIAL_API_KEY belum diatur. Salin .env.example menjadi .env lalu isi key Anda.' }),
          { status: 500, headers: { 'Content-Type': 'application/json' } },
        );
      }
      const upstreamUrl = new URL(UPSTREAM + url.pathname.replace('/api/v1', ''));
      for (const [k, v] of url.searchParams) {
        if (k !== 'api_token') upstreamUrl.searchParams.set(k, v);
      }
      upstreamUrl.searchParams.set('api_token', API_KEY);

      const init: RequestInit = { method: req.method, headers: { 'Content-Type': 'application/json' } };
      if (req.method !== 'GET') init.body = await req.text();
      const res = await fetch(upstreamUrl, init);
      const text = await res.text();
      return new Response(text, { status: res.status, headers: { 'Content-Type': 'application/json' } });
    }

    if (url.pathname === '/' || url.pathname === '/index.html') {
      const file = Bun.file('./public/index.html');
      return new Response(file, { headers: { 'Content-Type': 'text/html' } });
    }

    return new Response('Not found', { status: 404 });
  },
});

console.log(`PR.SOCIAL dashboard running at http://127.0.0.1:${PORT}`);
if (!API_KEY) console.log('WARNING: PRSOCIAL_API_KEY belum diatur — panggilan API akan gagal.');
