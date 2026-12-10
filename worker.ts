// Worker Cloudflare: front-end memanggil /api/* -> diteruskan ke https://api.pr.social/api/v1/*
// Token ditambahkan di sini dari secret PRSOCIAL_API_KEY, browser tidak pernah melihat key.
const UPSTREAM = 'https://api.pr.social/api/v1';

interface Env {
  PRSOCIAL_API_KEY?: string;
  ASSETS: { fetch(request: Request): Promise<Response> };
}

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    const url = new URL(req.url);

    if (url.pathname.startsWith('/api/v1/')) {
      if (!env.PRSOCIAL_API_KEY) {
        return new Response(
          JSON.stringify({ error: 'server_not_configured', message: 'PRSOCIAL_API_KEY belum diatur di Worker. Pasang secret dengan wrangler secret put PRSOCIAL_API_KEY.' }),
          { status: 500, headers: { 'Content-Type': 'application/json' } },
        );
      }
      const upstreamUrl = new URL(UPSTREAM + url.pathname.slice('/api/v1'.length));
      for (const [k, v] of url.searchParams) {
        if (k !== 'api_token') upstreamUrl.searchParams.set(k, v);
      }
      upstreamUrl.searchParams.set('api_token', env.PRSOCIAL_API_KEY);

      const init: RequestInit = { method: req.method, headers: { 'Content-Type': 'application/json' } };
      if (req.method !== 'GET') init.body = await req.text();
      const res = await fetch(upstreamUrl, init);
      const text = await res.text();
      return new Response(text, { status: res.status, headers: { 'Content-Type': 'application/json' } });
    }

    if (url.pathname === '/' || url.pathname === '/index.html') {
      return env.ASSETS.fetch(req);
    }

    return new Response('Not found', { status: 404 });
  },
};
