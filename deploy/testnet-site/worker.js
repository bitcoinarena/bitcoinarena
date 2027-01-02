//: testnet.bitcoinarena.io serves the Pages project bitcoin-arena-site (production branch main) through this Worker (custom domain).
// The root goes to the login page (arena-verify.github.io); the 1.9 app stays at /classic/ (the page's /v19/ copy).
// kanban #8616: this file is what runs - before and after a deploy, compare with tools/release/worker-check.mjs (README.md here).
//
// SETTING GUARDIAN_ORIGIN (https://<host>, no path): the host the guardian sockets /guardian-1..7/guardian and /fed2-8 go to. A secret of
// the Worker, never in the repository. Without it those paths answer 503.
//
// Cloudflare Pages 308s /x.html -> /x and /index.html -> /, and the login page fetches its own files with redirect: 'error', so a .html path
// is fetched at its pretty path and answered with its bytes at the asked path.
const MAIN = 'https://bitcoin-arena-site.pages.dev';
const LOGIN = 'https://arena-verify.github.io/login.html';
// THE OLD DOMAIN (kanban #937): every (sub)domain of it sends to the same place on the new one, path and query kept
const OLD_DOMAIN = /(^|\.)bitcoin-arena\.io$/;
const moved = (url) => { if (!OLD_DOMAIN.test(url.hostname)) return null; const to = new URL(url); to.hostname = url.hostname.replace(/bitcoin-arena\.io$/, 'bitcoinarena.io'); return Response.redirect(to.toString(), 308); };
// the seats' public addresses, given to the login page as ?node= hints when the asker names none - hints only, trusted for nothing
const SEATS = [1, 2, 3, 4, 5, 6, 7].map((n) => `https://seat${n}.testnet.bitcoinarena.io`);

const pretty = (p) => p.endsWith('/index.html') ? p.slice(0, -'index.html'.length) : p.endsWith('.html') ? p.slice(0, -'.html'.length) : null;
export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    { const went = moved(url); if (went) return went; }
    const origin = (env && env.ORIGIN) || MAIN;
    if (url.pathname === '/' && (request.method === 'GET' || request.method === 'HEAD')) {
      const q = new URLSearchParams(url.search);
      q.set('net', 'testnet');
      if (!q.getAll('node').length) for (const seat of SEATS) q.append('node', seat);
      return Response.redirect(`${LOGIN}?${q.toString()}`, 302);
    }
    // kanban #5112: a guardian socket goes straight to its guardian, not through the seat - a restarted or slow seat does not take its
    // guardian away; /fed2-8 has no seat host and goes the same way
    {
      const g = /^\/(guardian-[1-7]\/guardian(?:\/.*)?|fed2-8(?:\/.*)?)$/.exec(url.pathname);
      if (g) {
        const guardians = String((env && env.GUARDIAN_ORIGIN) || '').replace(/\/+$/, '');
        if (!guardians) return new Response('The guardian connection is not set up on this site.\n', { status: 503, headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' } });
        return fetch(new Request(`${guardians}/${g[1]}${url.search}`, request));
      }
    }
    {
      const m = /^\/(guardian|fed2)-([1-7])(\/.*)?$/.exec(url.pathname);
      if (m) {
        const host = `${m[1] === 'guardian' ? 'seat' : 'mseat'}${m[2]}.testnet.bitcoinarena.io`;
        return fetch(new Request(`https://${host}${m[3] || '/'}${url.search}`, request));
      }
    }
    if (url.pathname === '/classic') return Response.redirect(new URL('/classic/' + url.search, url).toString(), 308);
    if (url.pathname.startsWith('/classic/')) url.pathname = '/v19/' + url.pathname.slice('/classic/'.length);
    const p = url.pathname === '/' ? '/verify' : pretty(url.pathname);
    if (p !== null && (request.method === 'GET' || request.method === 'HEAD')) {
      const r = await fetch(new Request(origin + p + url.search, request), { redirect: 'manual' });
      if (r.status === 200 || r.status === 304) return r;
    }
    return fetch(new Request(origin + url.pathname + url.search, request));
  },
};
