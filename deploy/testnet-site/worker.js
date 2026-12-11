//: testnet.bitcoinarena.io serves the Pages project bitcoin-arena-site (production branch main) through this Worker (custom domain).
// kanban #4504 (owner 2026-12-09): the root is the 2.0 node chooser (verify.html); the 1.9 app stays at /classic/ (the page's /v19/ copy).
// Cloudflare Pages 308s /x.html -> /x and /index.html -> /, and the login page fetches its own files with redirect: 'error', so a .html path
// is fetched at its pretty path and answered with its bytes at the asked path.
const MAIN = 'https://bitcoin-arena-site.pages.dev';
// THE OLD DOMAIN (kanban #937): every (sub)domain of it sends to the same place on the new one, path and query kept
const OLD_DOMAIN = /(^|\.)bitcoin-arena\.io$/;
const moved = (url) => { if (!OLD_DOMAIN.test(url.hostname)) return null; const to = new URL(url); to.hostname = url.hostname.replace(/bitcoin-arena\.io$/, 'bitcoinarena.io'); return Response.redirect(to.toString(), 308); };
// kanban #4504: the page's compiled bootstrap hints (2026-11-28) name none of today's seat addresses, so a bare visit of the root gets the
// seats' public addresses as ?node= hints - hints only, trusted for nothing: the page checks the census against the chain itself.
const HINTS = [1, 2, 3, 4, 5, 6, 7].map((n) => `node=${encodeURIComponent(`https://seat${n}.testnet.bitcoinarena.io`)}`).join('&');

// kanban #4530/#4532 (owner 2026-12-11): the root is the login page of the 2.0 branch head (verify-next.html: it picks a node by itself on a
// testnet host, creates a testnet wallet on the sync servers there are, shows the 24 words and asks three back), until the seats run that
// head and verify.html is it. /verify.html stays the signed bytes of the release the seats run: the page's own-directory check reads that path.
const pretty = (p) => p.endsWith('/index.html') ? p.slice(0, -'index.html'.length) : p.endsWith('.html') ? p.slice(0, -'.html'.length) : null;
export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    { const went = moved(url); if (went) return went; }
    const origin = (env && env.ORIGIN) || MAIN;
    if (url.pathname === '/' && !url.search && (request.method === 'GET' || request.method === 'HEAD')) return Response.redirect(`${url.origin}/?${HINTS}`, 302);
    if (url.pathname === '/classic') return Response.redirect(new URL('/classic/' + url.search, url).toString(), 308);
    if (url.pathname.startsWith('/classic/')) url.pathname = '/v19/' + url.pathname.slice('/classic/'.length);
    const p = url.pathname === '/' ? '/verify-next' : pretty(url.pathname);
    if (p !== null && (request.method === 'GET' || request.method === 'HEAD')) {
      const r = await fetch(new Request(origin + p + url.search, request), { redirect: 'manual' });
      if (r.status === 200 || r.status === 304) return r;
    }
    return fetch(new Request(origin + url.pathname + url.search, request));
  },
};
