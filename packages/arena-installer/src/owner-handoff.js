// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE OWNER KEY HANDED TO THE SITE'S OWNER PAGE OUTSIDE THE INSTALLER (the owner's playtest 2026-10-26 on 2026.1.9.8, a node installed on
// 1.9.7 and updated: the site's owner page asked for the 24 words - "The update process should make sure the secret token is in the browser
// session so this works"). Only the installer's last button ever handed the key over (FinishSteps, #668); a node set up before that never
// had it. `bitcoinarena open` does it now: a one-time page on 127.0.0.1 opens the site's owner page and, when it asks, posts it the key -
// window to window, never in a URL - as the installer does. The page's address carries a random token; the key is answered once, to that
// page alone, and the server ends after it or after 3 minutes.
import { createServer } from 'node:http';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { ownerSecretFromSeed } from '../../arena-node/src/owner.js';
import { devSeedFromSeed } from '../../arena-node/src/owner-dev.js';

export const HANDOFF_FILE = 'owner-handoff.json';
const hex64 = /^[0-9a-f]{64}$/;

/**
 * The owner key of the node at `home` as the site's page takes it: { kind: 'owner', secret, dev } | { kind: 'nsec', secret } | null.
 * kanban #4860 (prepub K-03): a words node hands over only what its 24 words derive for the owner page - the owner key and the developer
 * key - never the master seed itself: the seed also makes the node's wallet, its identity and the emergency code, and the site's page keeps
 * what it is handed in localStorage on a public origin.
 */
export function ownerKeyOfSeed(seedHex) {
  const seed = Buffer.from(seedHex, 'hex');
  return { kind: 'owner', secret: Buffer.from(ownerSecretFromSeed(seed)).toString('hex'), dev: Buffer.from(devSeedFromSeed(seed)).toString('hex') };
}
export function ownerKeyOf(home) {
  let s = {};
  try { s = JSON.parse(readFileSync(join(home, 'state.json'), 'utf8')); } catch { return null; }
  if (s.control === 'nostr') {
    try {
      const db = new DatabaseSync(join(home, 'node.db'), { readOnly: true });
      try { const r = db.prepare('SELECT secret FROM identity WHERE one = 0').get(); return r ? { kind: 'nsec', secret: Buffer.from(r.secret).toString('hex') } : null; } finally { db.close(); }
    } catch { return null; }
  }
  if ((s.owner || {}).mode === 'seed' && existsSync(join(home, 'seed.hex'))) {
    const seed = readFileSync(join(home, 'seed.hex'), 'utf8').trim();
    return hex64.test(seed) ? ownerKeyOfSeed(seed) : null;
  }
  return null;
}

/**
 * EVERY NODE'S OWNER KEY AT ONCE (kanban #713, 2026-10-26: "You need to store credentials for *all* owner pages where its needed and provide
 * links"): the nodes here (machine-nodes.js nodesHere) with a key the site's page takes - { keys: [{ node, kind, secret, dev? }], links:
 * [{ node, label, url }], homes } - one hand-over stores them all, each under its node.
 */
export function allOwnerKeys(nodes, ownerSite) {
  const keys = [], links = [], homes = [];
  for (const n of nodes) {
    const k = n.key && ownerKeyOf(n.home);
    if (!k) continue;
    keys.push({ node: n.key, ...k }); homes.push(n.home);
    links.push({ node: n.key, label: n.instance ? `Node ${n.instance}` : 'Node 1', url: `${ownerSite}#node=${n.key}${n.port ? `&local=${encodeURIComponent(`http://127.0.0.1:${n.port}`)}` : ''}` });
  }
  return { keys, links, homes };
}

/** When the key was last handed over from this node's home, or null. */
export function handedAt(home) {
  try { const j = JSON.parse(readFileSync(join(home, HANDOFF_FILE), 'utf8')); return Number(j.atMs) || null; } catch { return null; }
}

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
/** The one-time page: it opens `target` (the site's owner page with owner-handoff) and posts the key when that page asks. */
export function handoffPage({ target, token, links = [] }) {
  const origin = new URL(target).origin;
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Bitcoin Arena · Owner sign-in</title>
<style>:root{color-scheme:dark}body{margin:0;background:#0d1117;color:#e8edf3;font:16px/1.5 system-ui,-apple-system,sans-serif}
main{max-width:560px;margin:12vh auto;padding:0 16px}h1{font-size:22px}p{color:#9aa7b4}
button{font:inherit;font-weight:600;background:#f2a93b;color:#111;border:0;border-radius:10px;padding:12px 20px;cursor:pointer}
.ok{color:#5cc96b}.bad{color:#ef6b6b}</style></head><body><main>
<h1>Sign in on your owner page</h1>
<p>This hands your owner key from this computer to your owner page on ${esc(origin.replace(/^https:\/\//, ''))}, browser window to browser window. It stays in this browser only.</p>
<p><button id="go" type="button">Open my owner page</button></p>
<p id="say"></p>
<ul id="links" style="line-height:2"></ul>
<script>
const TARGET = ${JSON.stringify(target)}, ORIGIN = ${JSON.stringify(origin)}, BASE = '/' + ${JSON.stringify(token)}, LINKS = ${JSON.stringify(links).replace(/</g, '\\u003c')};
const say = (t, c) => { const e = document.getElementById('say'); e.textContent = t; e.className = c || ''; };
let w = null;
addEventListener('message', async (e) => {
  if (!w || e.source !== w || e.origin !== ORIGIN || !e.data || e.data.type !== 'arena-owner-ready') return;
  try {
    const k = await (await fetch(BASE + '/key', { cache: 'no-store', credentials: 'same-origin' })).json();
    if (!k.ok) return say('Not handed over: ' + k.why, 'bad');
    w.postMessage(k.keys ? { type: 'arena-owner-key', keys: k.keys } : { type: 'arena-owner-key', kind: k.kind, secret: k.secret, dev: k.dev }, ORIGIN);
    fetch(BASE + '/done', { method: 'POST', credentials: 'same-origin' }).catch(() => {});
    say(LINKS.length > 1 ? 'Done: all ' + LINKS.length + ' owner pages are signed in in this browser.' : 'Done: your owner page is signed in. You can close this tab.', 'ok');
    document.getElementById('go').hidden = true;
    const ul = document.getElementById('links');
    for (const l of LINKS) { const li = document.createElement('li'); const a = document.createElement('a'); a.href = l.url; a.target = '_blank'; a.rel = 'noopener'; a.textContent = l.label + ' · ' + l.node.slice(0, 8) + '…'; li.appendChild(a); ul.appendChild(li); }
  } catch (err) { say('Not handed over: ' + err.message, 'bad'); }
});
const go = () => { w = window.open(TARGET, '_blank'); if (w) say('Your owner page opened in a new tab …'); else say('Your browser blocked the new tab: press the button.', 'bad'); return w; };
document.getElementById('go').onclick = go;
go();
</script></main></body></html>`;
}

/**
 * Serves the one-time page on 127.0.0.1. Answers { url, done } - done resolves with true once the key was handed over (recorded in
 * <home>/owner-handoff.json), false after `ttlMs` or once a second opener spoiled it; the server is closed either way.
 *
 * kanban #4863 (prepub K-06): the address (with its token) reaches the browser on the command line of open / xdg-open / the browser itself,
 * which every local user reads in `ps`. So the address only opens the page, once: its first opener gets a fresh secret as an HttpOnly,
 * SameSite=Strict cookie, and /key and /done answer only that cookie with a browser's fetch metadata of a same-origin fetch (a missing
 * header is refused). Anyone else who opens the address - a second opener without the cookie - spoils the hand-over: no key is answered
 * to anyone and the page says so. The key is held back until `holdMs` after the page was first opened, so a local user who reads the
 * address and opens it before the owner's browser is caught by the browser's own visit before the key leaves. Limit: a browser that takes
 * longer than `holdMs` to start leaves that window open; the address still never answers the key by itself.
 */
export function serveHandoff({ home, key, target, links = [], homes = null, ttlMs = 180000, holdMs = 3000, port = 0, now = () => Date.now() }) {
  const token = randomBytes(24).toString('base64url');
  const session = randomBytes(32).toString('hex');
  let taken = false, answered = false, finish = null, openedAt = null, spoiled = false, ended = false;
  const done = new Promise((ok) => { finish = ok; });
  const end = (v, ms = 0) => { if (ended) return; ended = true; setTimeout(() => { server.close(); finish(v); }, ms); };
  const cookieOk = (req) => {
    const m = /(?:^|;\s*)arena-handoff=([0-9a-f]{64})(?:;|$)/.exec(String(req.headers.cookie || ''));
    return !!m && timingSafeEqual(Buffer.from(m[1]), Buffer.from(session));
  };
  // a same-origin fetch of the page itself, as a browser marks it; a request without the headers is refused
  const fetchOk = (req) => req.headers['sec-fetch-site'] === 'same-origin' && ['cors', 'same-origin'].includes(req.headers['sec-fetch-mode'])
    && (req.headers['sec-fetch-dest'] || 'empty') === 'empty';
  const server = createServer((req, res) => {
    const host = String(req.headers.host || '');
    const path = String(req.url || '').split('?')[0];
    // this page's own address only (a site that points a name at 127.0.0.1 gets nothing), and no other site's request
    const own = host === `127.0.0.1:${server.address().port}` && !(req.headers['sec-fetch-site'] && !['same-origin', 'none'].includes(req.headers['sec-fetch-site']));
    const send = (code, type, body, extra = {}) => { res.writeHead(code, { 'content-type': type, 'cache-control': 'no-store', 'referrer-policy': 'no-referrer', ...extra }); res.end(body); };
    const spoilt = { ok: false, why: 'this sign-in address was opened by someone else too, so nothing was handed over; run the command again' };
    if (!own) return send(404, 'text/plain', 'not here');
    if (req.method === 'GET' && path === `/${token}`) {
      if (openedAt === null && !spoiled) {
        openedAt = now();
        return send(200, 'text/html; charset=utf-8', handoffPage({ target, token, links }), { 'set-cookie': `arena-handoff=${session}; Path=/${token}; HttpOnly; SameSite=Strict` });
      }
      if (!spoiled && cookieOk(req)) return send(200, 'text/html; charset=utf-8', handoffPage({ target, token, links }));   // the same browser reloads
      if (answered) return send(410, 'text/plain; charset=utf-8', 'The key was handed over already; run the command again.');
      // kanban #4863: a second opener without the first one's cookie - someone read the address; nobody gets the key now
      if (!spoiled) { spoiled = true; if (!taken) end(false, 500); }
      return send(409, 'text/plain; charset=utf-8', `Not handed over: ${spoilt.why}.`);
    }
    if (req.method === 'GET' && path === `/${token}/key`) {
      if (spoiled) return send(409, 'application/json', JSON.stringify(spoilt));
      if (!cookieOk(req) || !fetchOk(req)) return send(403, 'application/json', JSON.stringify({ ok: false, why: 'only the browser that opened this page gets the key' }));
      if (taken) return send(410, 'application/json', JSON.stringify({ ok: false, why: 'the key was handed over already; run the command again' }));
      taken = true;
      const wait = Math.max(0, openedAt + holdMs - now());
      setTimeout(() => {
        if (spoiled) { send(409, 'application/json', JSON.stringify(spoilt)); end(false); return; }
        answered = true;
        send(200, 'application/json', JSON.stringify({ ok: true, ...key }));
      }, wait);
      return;
    }
    if (req.method === 'POST' && path === `/${token}/done` && taken && !spoiled && cookieOk(req) && fetchOk(req)) {
      for (const h of homes || [home]) { try { writeFileSync(join(h, HANDOFF_FILE), JSON.stringify({ atMs: now() }) + '\n', { mode: 0o600 }); } catch { /* asked again next time */ } }
      send(200, 'application/json', '{"ok":true}');
      end(true, 500);
      return;
    }
    return send(404, 'text/plain', 'not here');
  });
  const timer = setTimeout(() => end(false), ttlMs);
  timer.unref();
  return new Promise((ok, fail) => {
    server.once('error', fail);
    server.listen(port, '127.0.0.1', () => ok({ url: `http://127.0.0.1:${server.address().port}/${token}`, done: done.finally(() => clearTimeout(timer)) }));
  });
}
