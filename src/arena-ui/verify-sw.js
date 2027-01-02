// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE NODE-ORIGIN GUARD (kanban #4531, owner 2026-12-11: "Inhalte der Node pruefen, die wir weiterleiten ... alles ueber ein unsichtbares
// iframe pruefen, bevor die eigentliche Weiterleitung passiert"): a service worker a node serves at /site/verify-sw.js (a line of the signed
// PAGE-SHA256SUMS like every file of the page). The login page, before it sends the player to https://<node>/site/, has the node's
// verify-sw.html register it and hands it the signed list (and this script's own sha256, which the login page checked against that list).
// From then on every response of /site/ is hashed here and served only when it is the file the list names; anything else - a file the list
// does not name, other bytes - is not served: a navigation gets a red stop page, a file load fails and the open pages are told.
// A new version of this script is installed only if its bytes hash to the sha256 the login page gave (a node cannot swap the guard).
// It loads nothing and keeps its state in one Cache Storage entry. No secret passes through it.
// NO SIGNATURE, NO BYTES (kanban #4894, spec ruling 14786 points 1-2): a file fetched from the node is served only with the node's
// x-arena-served-file header - its BIP-340 signature, by the key of the node the login page sent the player to, over (this origin, the
// file's path, sha256 of its bytes, the release id, the time in ms), the time at most 5 minutes off this clock. A signed answer whose bytes
// the signed list does not name is SERVED_FOREIGN_FILE: the signed tuple is kept (Cache Storage 'arena-verify-evidence'), the open pages
// are told, and it is posted to the census seats the login page named (POST /served-file-proof) with the release's files.
'use strict';
const ARENA_SW = (() => {
  const STORE = 'arena-verify-sw', KEY = 'config', FILES = 'arena-verify-files';   // kanban #4531: the verified files, by sha256
  const EVIDENCE = 'arena-verify-evidence', SIGNED_HEADER = 'x-arena-served-file', SKEW_MS = 5 * 60 * 1000;
  // kanban #4914: NOT YET REQUIRED - until every seat signs, an unsigned file is served on its hash alone (as before #4894)
  const SIGNED_REQUIRED = false;
  const hex = (b) => Array.from(new Uint8Array(b), (x) => x.toString(16).padStart(2, '0')).join('');
  const sha256 = async (bytes) => hex(await crypto.subtle.digest('SHA-256', bytes));
  // ---- BIP-340 verification (kanban #4894), plain BigInt: the guard loads nothing ----
  const Pm = 2n ** 256n - 0x1000003d1n, Nm = 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n;
  const Gx = 0x79be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798n, Gy = 0x483ada7726a3c4655da4fbfc0e1108a8fd17b448a68554199c47d08ffb10d4b8n;
  const md = (a, m = Pm) => { const r = a % m; return r < 0n ? r + m : r; };
  const pw = (b, e, m = Pm) => { let r = 1n; b = md(b, m); while (e > 0n) { if (e & 1n) r = r * b % m; b = b * b % m; e >>= 1n; } return r; };
  const unhexB = (s) => Uint8Array.from(String(s).match(/../g) || [], (x) => parseInt(x, 16));
  const big = (b) => BigInt('0x' + (hex(b) || '0'));
  const dbl = (p) => {
    if (!p || p[1] === 0n) return null;
    const [X, Y, Z] = p, A = X * X % Pm, B = Y * Y % Pm, C = B * B % Pm;
    const D = md(2n * (md((X + B) * (X + B) - A - C))), E = 3n * A % Pm, F = E * E % Pm;
    const X3 = md(F - 2n * D); return [X3, md(E * md(D - X3) - 8n * C), 2n * Y * Z % Pm];
  };
  const add = (p, q) => {
    if (!p) return q; if (!q) return p;
    const [X1, Y1, Z1] = p, [X2, Y2, Z2] = q, Z1Z1 = Z1 * Z1 % Pm, Z2Z2 = Z2 * Z2 % Pm;
    const U1 = X1 * Z2Z2 % Pm, U2 = X2 * Z1Z1 % Pm, S1 = Y1 * Z2 % Pm * Z2Z2 % Pm, S2 = Y2 * Z1 % Pm * Z1Z1 % Pm;
    if (U1 === U2) return S1 === S2 ? dbl(p) : null;
    const H = md(U2 - U1), I = 4n * H * H % Pm, J = H * I % Pm, r = md(2n * (S2 - S1)), V = U1 * I % Pm;
    const X3 = md(r * r - J - 2n * V);
    return [X3, md(r * md(V - X3) - 2n * S1 * J), md((Z1 + Z2) * (Z1 + Z2) - Z1Z1 - Z2Z2) * H % Pm];
  };
  const affine = (p) => { if (!p) return null; const zi = pw(p[2], Pm - 2n), zi2 = zi * zi % Pm; return [p[0] * zi2 % Pm, p[1] * zi2 % Pm * zi % Pm]; };
  const liftX = (x) => { if (x >= Pm) return null; const c = md(x * x % Pm * x + 7n); const y = pw(c, (Pm + 1n) / 4n); if (y * y % Pm !== c) return null; return [x, y & 1n ? Pm - y : y, 1n]; };
  const taggedHash = async (tag, ...parts) => {
    const t = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(tag)));
    const n = parts.reduce((a, b) => a + b.length, 0), m = new Uint8Array(64 + n); m.set(t, 0); m.set(t, 32);
    let at = 64; for (const b of parts) { m.set(b, at); at += b.length; }
    return new Uint8Array(await crypto.subtle.digest('SHA-256', m));
  };
  /** BIP-340 verify: sig 64, msg 32, key 32 (bytes). */
  const schnorrVerify = async (sig, msg, key) => {
    if (sig.length !== 64 || msg.length !== 32 || key.length !== 32) return false;
    const P = liftX(big(key)); if (!P) return false;
    const r = big(sig.subarray(0, 32)), s = big(sig.subarray(32)); if (r >= Pm || s >= Nm) return false;
    const e = md(big(await taggedHash('BIP0340/challenge', sig.subarray(0, 32), key, msg)), Nm), ne = md(Nm - e, Nm);
    const G = [Gx, Gy, 1n], GP = add(G, P);
    let R = null;
    for (let i = 255n; i >= 0n; i--) { R = dbl(R); const a = (s >> i) & 1n, b = (ne >> i) & 1n; if (a && b) R = add(R, GP); else if (a) R = add(R, G); else if (b) R = add(R, P); }
    const A = affine(R); return !!A && (A[1] & 1n) === 0n && A[0] === r;
  };
  /** The served-file digest (served-file.js servedFileDigest). */
  const servedFileDigest = async ({ origin, path, bodyHash, releaseId, timeMs }) => {
    const o = new TextEncoder().encode(origin), p = new TextEncoder().encode(path);
    const m = new Uint8Array(2 + o.length + 2 + p.length + 72), v = new DataView(m.buffer); let at = 0;
    v.setUint16(at, o.length); at += 2; m.set(o, at); at += o.length; v.setUint16(at, p.length); at += 2; m.set(p, at); at += p.length;
    m.set(unhexB(bodyHash), at); at += 32; m.set(unhexB(releaseId), at); at += 32; v.setBigUint64(at, BigInt(timeMs));
    return taggedHash('ARENA/v1/ServedFile', m);
  };
  /** Does the node's header stand for this answer? { ok, tuple } or { ok: false, why }. */
  const signedBy = async (value, { node, origin, path, bodyHash, nowMs = Date.now() }) => {
    const m = /^v1 ([0-9a-f]{64}) ([0-9a-f]{64}) (0|[1-9][0-9]{0,15}) ([0-9a-f]{128})$/.exec(String(value || '').trim());
    if (!m) return { ok: false, why: 'it carries no signature of the node' };
    if (!/^[0-9a-f]{64}$/.test(String(node || ''))) return { ok: false, why: 'this browser does not know the key of the node it was sent to' };
    if (m[1] !== node) return { ok: false, why: 'it is signed by another key than the node\'s' };
    const timeMs = Number(m[3]);
    if (!Number.isSafeInteger(timeMs) || Math.abs(nowMs - timeMs) > SKEW_MS) return { ok: false, why: 'its signed time is more than 5 minutes off this clock' };
    let ok = false;
    try { ok = await schnorrVerify(unhexB(m[4]), await servedFileDigest({ origin, path, bodyHash, releaseId: m[2], timeMs }), unhexB(m[1])); } catch { ok = false; }
    return ok ? { ok: true, tuple: { node: m[1], origin, path, bodyHash, releaseId: m[2], timeMs, sig: m[4] } } : { ok: false, why: 'its signature does not stand for these bytes' };
  };
  /**
   * A signed foreign file kept, told and REPORTED AT ONCE (kanban #4894, owner: "no user action"): posted to the census seats the login page
   * named (never this node), again with backoff until one confirms it holds the offence; the stop page hands it back to the login page, which
   * keeps it in its IndexedDB and resumes it on every visit. No payout target: reporting earns nothing.
   */
  const BACKOFF_MS = [0, 1000, 2000, 4000, 8000, 16000];
  const keepEvidence = async (cfg, tuple, { fetcher = fetch, sleep = (ms) => new Promise((r) => setTimeout(r, ms)) } = {}) => {
    const item = { tuple, sums: cfg.sums || null, sigs: cfg.sigs || null, pageHashes: cfg.list || null, keptMs: Date.now() };
    try {
      const c = await caches.open(EVIDENCE); const r = await c.match('list'); let list = r ? await r.json() : [];
      if (!Array.isArray(list)) list = [];
      if (!list.some((x) => x && x.tuple && x.tuple.sig === tuple.sig)) { list.push(item); list = list.slice(-64); }
      await c.put('list', new Response(JSON.stringify(list), { headers: { 'content-type': 'application/json' } }));
    } catch { /* told and posted all the same */ }
    await tell({ t: 'arena-sw-evidence', tuple });
    const seats = (Array.isArray(cfg.seats) ? cfg.seats : []).filter((u) => u !== self.location.origin).slice(0, 16), by = [];
    const body = JSON.stringify({ tuple: item.tuple, sums: item.sums, sigs: item.sigs, pageHashes: item.pageHashes });
    const sending = (async () => {
      for (const wait of BACKOFF_MS) {
        if (wait) await sleep(wait);
        await Promise.all(seats.filter((u) => !by.includes(u)).map(async (u) => {
          try { const r = await fetcher(new Request(`${u}/served-file-proof`, { method: 'POST', body, credentials: 'omit', headers: { 'content-type': 'application/json' } })); const j = r.ok ? await r.json().catch(() => null) : null; if (j && j.ok) by.push(u); } catch { /* the next try */ }
        }));
        if (by.length) break;
      }
      await tell({ t: 'arena-sw-evidence-reported', sig: tuple.sig, by: [...by] });
      return by.length;
    })();
    return { item, sending };
  };
  /** PAGE-SHA256SUMS (arena-page-hashes/1) -> { path: { sha256, size } }; throws on anything else. */
  const parseList = (text) => {
    const lines = String(text).split('\n'); if (lines[lines.length - 1] === '') lines.pop();
    if (lines[0] !== 'arena-page-hashes/1') throw new Error('not a PAGE-SHA256SUMS');
    const files = {};
    for (const l of lines.slice(1)) {
      if (/^(csp|csp-legacy|entry) /.test(l)) continue;
      const m = /^([0-9a-f]{64}) {2}(\d+) {2}(.+)$/.exec(l); if (!m) throw new Error('not a PAGE-SHA256SUMS line');
      files[m[3]] = { sha256: m[1], size: Number(m[2]) };
    }
    return files;
  };
  // THE CONFIGURATION ALSO IN IndexedDB (kanban #5129, measured WebKit on a phone 2026-12-15 21:22Z and 21:26Z: 40 s with no page of this origin open -
  // at a game's hoster - and the Cache Storage entry was gone, its cache name kept; IndexedDB and localStorage kept their values; the way back
  // got the stop page): kept in both, read from the Cache first and from IndexedDB when the Cache lost it. One record; a page of this origin
  // could write either store as it could the Cache before - the files are still hashed against the list before they are served.
  const IDB = 'arena-verify-sw', IDB_STORE = 'kv';
  const idb = (fn) => new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') { reject(new Error('no IndexedDB')); return; }
    const o = indexedDB.open(IDB, 1);
    o.onupgradeneeded = () => { o.result.createObjectStore(IDB_STORE); };
    o.onerror = () => reject(o.error || new Error('IndexedDB not opened'));
    o.onsuccess = () => { const db = o.result; let out; try { fn(db, (v) => { out = v; }, (e) => { db.close(); reject(e); }, () => { db.close(); resolve(out); }); } catch (e) { db.close(); reject(e); } };
  });
  const idbGet = (k) => idb((db, set, fail, done) => { const tx = db.transaction(IDB_STORE, 'readonly'); const g = tx.objectStore(IDB_STORE).get(k); g.onsuccess = () => set(g.result); tx.oncomplete = done; tx.onerror = () => fail(tx.error); });
  const idbPut = (k, v) => idb((db, set, fail, done) => { const tx = db.transaction(IDB_STORE, 'readwrite'); tx.objectStore(IDB_STORE).put(v, k); tx.oncomplete = done; tx.onerror = () => fail(tx.error); });
  const load = async () => {
    try { const c = await caches.open(STORE); const r = await c.match(KEY); if (r) return await r.json(); } catch { /* IndexedDB next */ }
    try { const t = await idbGet(KEY); if (typeof t !== 'string') return null; const cfg = JSON.parse(t);
      try { const c = await caches.open(STORE); await c.put(KEY, new Response(t, { headers: { 'content-type': 'application/json' } })); } catch { /* read from IndexedDB again */ }
      return cfg; } catch { return null; }
  };
  const save = async (cfg) => { const t = JSON.stringify(cfg); const c = await caches.open(STORE); await c.put(KEY, new Response(t, { headers: { 'content-type': 'application/json' } })); try { await idbPut(KEY, t); } catch { /* the Cache alone, as before */ } };
  const scopePath = () => new URL(self.registration ? self.registration.scope : self.location.href).pathname.replace(/[^/]*$/, '');
  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const NOTICE = 'This node sent a changed file. We stopped it and reported it. Please choose another node.';   // kanban #4894
  const stopPage = (why, path, ev = null) => new Response(`<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Stopped</title>`
    + `<body style="margin:0;background:#2a0b0b;color:#fff;font:16px/1.5 system-ui,sans-serif"><div style="max-width:560px;margin:40px auto;padding:24px;border:2px solid #ff6b5e;border-radius:16px;background:#3a1212">`
    + `<h1 style="margin:0 0 8px;color:#ff6b5e">Stopped</h1><p>This node served a file that is not in its signed Bitcoin Arena release, so this page does not run it.</p>`
    + (ev ? `<p><strong>${esc(NOTICE)}</strong></p>` : '')
    + `<p style="opacity:.8">${esc(why)}${path ? ` - <code>${esc(path)}</code>` : ''}</p>`
    + (ev && ev.back ? `<p><a style="color:#fff" href="${esc(ev.back + '#arena-evidence=' + encodeURIComponent(JSON.stringify(ev.item)))}" target="_top">Back to the login page</a> (it keeps the report and sends it again until a node holds it).</p>` : '<p>Go back to the login page and choose another node.</p>')
    + '</div></body>',
    { status: 409, headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'x-arena-sw': 'stopped' } });
  // A NODE THAT DOES NOT ANSWER IS NOT A TAMPERING NODE (kanban #5208, 2026-12-16: a seat went down - 502, then no answer - and a signed-in
  // profile got the red "served a file that is not in its signed release" page): no answer, a 5xx or any other failed answer gets this calm
  // page - the node is down, pick another one on the login page (the link is the login page this browser came from, kept at the hand-over).
  // The red page stays for files the release does not name or whose bytes differ. It loads nothing and runs no script.
  const downPage = (why, path, back) => new Response(`<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Node not answering</title>`
    + `<body style="margin:0;background:#0b0f1a;color:#e8eaf0;font:16px/1.5 system-ui,-apple-system,sans-serif"><main style="max-width:520px;margin:0 auto;padding:48px 20px">`
    + `<h1 style="margin:0 0 18px;color:#f7931a;font-size:22px">This node does not answer</h1>`
    + `<p>It may be down or restarting. Nothing is wrong with your wallet: open the login page and choose another node.</p>`
    + (back ? `<p><a style="display:inline-block;padding:10px 16px;border-radius:10px;background:#f7931a;color:#0b0f1a;font-weight:600;text-decoration:none" href="${esc(back)}" target="_top">Open the login page</a></p>` : '<p>Go back to the login page and choose another node.</p>')
    + `<p style="opacity:.7;font-size:14px">${esc(why)}${path ? ` - <code>${esc(path)}</code>` : ''}</p></main></body>`,
    { status: 503, headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'x-arena-sw': 'unreachable' } });
  // NO CONFIGURATION KEPT IS NOT A DEAD END (kanban #5129, WebKit on a phone 2026-12-15 18:54Z: back from a game at mseat1 to this node's
  // /site/?returned=, the guard had nothing kept and the player saw this red page): a navigation goes through the login page this browser came
  // from (arena.login.back, kept by the registrar at the hand-over), which checks the node again and hands the guard its list - at most once a
  // minute in a tab; a second time the page says so and links it. Only an https address; the page loads nothing.
  // IN THE LOGIN PAGE'S FRAME (kanban #5414) the page does not load the login page inside itself: it asks the page on top for the sign-in
  // (verify-stage.js); no yes within 2 s, or asked less than a minute ago: the sentence and a link that opens the login page as the page.
  const reloginPage = (path) => new Response(`<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Bitcoin Arena</title>`
    + `<body style="margin:0;background:#0b0f1a;color:#e8eaf0;font:16px/1.5 system-ui,-apple-system,sans-serif"><main style="max-width:520px;margin:0 auto;padding:48px 20px">`
    + `<h1 style="margin:0 0 18px;color:#f7931a;font-size:22px">Bitcoin Arena</h1><p>Checking this node again through your login page…</p>`
    + `<p id="arena-sw-again" hidden>This browser has no verified release for this node${path ? ` (<code>${esc(path)}</code>)` : ''}. Open it through the login page.</p></main>`
    + `<script>(function(){var el=document.getElementById('arena-sw-again');try{var b=String(localStorage.getItem('arena.login.back')||''),k='arena.relogin.guard.at',l=Number(sessionStorage.getItem(k)||0);`
    + `var u=null;try{u=new URL(b);}catch(e){u=null;}var f=typeof window!=='undefined'&&window.parent!==window,bad=!u||u.origin!=='https://arena-verify.github.io'||!/[^ ]/.test(b);`
    + `var show=function(){el.hidden=false;if(f&&!bad){var a=document.createElement('a');a.href=b;a.target='_top';a.style.color='#fff';a.textContent='Open the login page';el.append(' ',a);}};`
    + `if(bad||Date.now()-l<60000){show();return;}sessionStorage.setItem(k,String(Date.now()));if(!f){location.replace(b);return;}`
    + `var t=setTimeout(show,2000);window.addEventListener('message',function(e){var d=e.data;if(e.source===window.parent&&e.origin===u.origin&&d&&d.t==='arena-stage-answer/1'&&d.ok===true)clearTimeout(t);});`
    + `window.parent.postMessage({t:'arena-stage/1',ask:'login',why:'guard'},u.origin);}catch(e){el.hidden=false;}})();</script></body>`,
    { status: 200, headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'x-arena-sw': 'relogin' } });
  const tell = async (msg) => { try { for (const c of await self.clients.matchAll({ includeUncontrolled: true })) c.postMessage(msg); } catch { /* none open */ } };
  // A NEWER SIGNED RELEASE OF THIS NODE (kanban #5121b, the owner's phone 2026-12-15: the page was swapped five times that day and a guard kept the
  // list the login page gave at sign-in - every new file "not the signed ones" and the lobby stopped at "Finding the nodes" until the login page
  // ran again): on a file the kept list does not name or whose bytes differ, the node's own signed release is read again (/release/sums,
  // /release/sums.sigs, /release/page-hashes) and taken only when the release keys the login page configured (`trust`: keys, threshold, and for a
  // testnet test build its mark line) signed it, its page list is the sums' PAGE-SHA256SUMS line, and it names this very guard (a new guard needs
  // the login page). At most once a minute; anything less and the file is stopped as before.
  const b64 = (s) => Uint8Array.from(atob(String(s)), (c) => c.charCodeAt(0));
  const sumsLineOf = (text, name) => { for (const l of String(text).split('\n')) { const m = /^([0-9a-f]{64}) [ *](.+)$/.exec(l.replace(/\r$/, '')); if (m && m[2] === name) return m[1]; } return null; };
  const ed25519 = async (keyHex, sigB64, bytes) => { try { const k = await crypto.subtle.importKey('raw', unhexB(keyHex), { name: 'Ed25519' }, false, ['verify']); return await crypto.subtle.verify({ name: 'Ed25519' }, k, b64(sigB64), bytes); } catch { return false; } };
  const REFRESH_MS = 60000;
  let refreshing = null;
  const refresh = (cfg, fetcher, ms) => {
    const t = cfg && cfg.trust;
    if (!t || !Array.isArray(t.keys) || !t.keys.length || !(Number(t.threshold) >= 1)) return Promise.resolve(null);
    if (Date.now() - (Number(cfg.refreshedAtMs) || 0) < REFRESH_MS) return Promise.resolve(null);
    if (refreshing) return refreshing;
    refreshing = (async () => {
      try {
        // silent twice is an answer that did not come (fetchFile, kanban #7540): nothing is taken, and it is asked again after REFRESH_MS
        const get = async (p) => { const f = await fetchFile(fetcher, self.location.origin + p, ms, { cache: 'no-store' }); return f && f.r.ok ? new Uint8Array(f.bytes) : null; };
        const [sums, sigs, hashes] = await Promise.all([get('/release/sums'), get('/release/sums.sigs'), get('/release/page-hashes')]);
        await save({ ...cfg, refreshedAtMs: Date.now() });
        if (!sums || !sigs || !hashes) return null;
        const dec = new TextDecoder(), sumsText = dec.decode(sums), sigsText = dec.decode(sigs), listText = dec.decode(hashes);
        if (t.devMark && sumsLineOf(sumsText, 'TESTNET-DEV-BUILD') !== t.devMark) return null;
        const good = new Set();
        for (const l of sigsText.split('\n')) { const [k, sg] = l.trim().split(/\s+/); const key = String(k || '').toLowerCase(); if (sg && t.keys.includes(key) && !good.has(key) && await ed25519(key, sg, sums)) good.add(key); }
        if (good.size < Number(t.threshold)) return null;
        if (sumsLineOf(sumsText, 'PAGE-SHA256SUMS') !== await sha256(hashes)) return null;
        const files = parseList(listText);
        if (!files['verify-sw.js'] || files['verify-sw.js'].sha256 !== cfg.selfHash) return null;
        const next = { ...cfg, files, list: listText, sums: sumsText, sigs: sigsText, releaseId: await sha256(sums), bundle: await sha256(hashes), atMs: Date.now(), refreshedAtMs: Date.now() };
        await save(next);
        await tell({ t: 'arena-sw-refreshed', bundle: next.bundle });
        return next;
      } catch { return null; } finally { refreshing = null; }
    })();
    return refreshing;
  };
  // A NODE THAT FALLS SILENT IN THE MIDDLE (kanban #7540: neither the headers nor the body had a limit, the lobby stayed blank without a word):
  // silence is `ms` without a new byte, counted anew at the headers and at every piece - a slow line that keeps sending is never cut. A silent
  // ask is given up and asked once more from the start; silent again gives null. Nothing partial leaves here: all of the body, or nothing.
  const SILENT_MS = 20000;
  const fetchFile = async (fetcher, url, ms, how) => {
    for (let ask = 0; ask < 2; ask++) {
      const ac = typeof AbortController === 'function' ? new AbortController() : null;   // every service worker has it
      let timer = null, silent = false, cut = () => {};
      const quiet = new Promise((_, no) => { cut = no; });
      quiet.catch(() => 0);
      const beat = () => { if (typeof setTimeout !== 'function') return; clearTimeout(timer); timer = setTimeout(() => { silent = true; cut(new Error('silent')); if (ac) ac.abort(); }, ms); };
      const heard = (p) => Promise.race([p, quiet]);
      try {
        beat();
        const r = await heard(fetcher(new Request(url, { method: 'GET', credentials: 'omit', redirect: 'error', ...how, ...(ac ? { signal: ac.signal } : {}) })));
        if (!r.ok) return { r };
        beat();
        if (!r.body) return { r, bytes: await heard(r.arrayBuffer()) };
        const reader = r.body.getReader(), parts = [];
        for (;;) { const { done, value } = await heard(reader.read()); if (done) break; if (value.byteLength) beat(); parts.push(value); }
        const all = new Uint8Array(parts.reduce((n, p) => n + p.byteLength, 0));
        parts.reduce((at, p) => { all.set(p, at); return at + p.byteLength; }, 0);
        return { r, bytes: all.buffer };
      } catch (e) {
        if (!silent) throw e;
      } finally { if (timer !== null) clearTimeout(timer); }
    }
    return null;
  };
  // THE LOBBY MAY STAND IN THE LOGIN PAGE'S FRAME (kanban #5414): index.html alone names the login page's origin in frame-ancestors, in place of the
  // node's 'none' - the origin of the configuration's `back`, only when it is one of the login page's own (index.html ARENA_OUR_LOGIN's rule; a
  // test holds the two lists together) and the configuration says `staged` (kanban #8110). The kept copy holds the node's header as it came.
  const LOGINS = ['https://arena-verify.github.io'];
  const loginOriginOf = (back) => {
    try {
      const x = new URL(String(back)), near = (h) => /^(localhost|127\.0\.0\.1|\[::1\])$|\.localhost$/.test(h);
      return LOGINS.includes(x.origin) || (/^https?:$/.test(x.protocol) && near(x.hostname) && near(new URL(self.location.origin).hostname)) ? x.origin : null;
    } catch { return null; }
  };
  const framedBy = (csp, origin) => {
    const text = String(csp || ''), own = /(^|[;,])(\s*)frame-ancestors(?=[\s;,]|$)[^;,]*/i;
    if (own.test(text)) return text.replace(own, (m, a, b) => `${a}${b}frame-ancestors ${origin}`);
    return text ? `${text}; frame-ancestors ${origin}` : `frame-ancestors ${origin}`;
  };
  /** The answer for one request of the scope: { response } served, or stopped. `fetcher` the network. */
  const answer = async (request, { fetcher = fetch, config = null, files = true, ...opts } = {}) => {
    let why_ = null;
    const url = new URL(request.url), base = scopePath();
    const rel = decodeURIComponent(url.pathname.slice(base.length)) || 'index.html';
    const nav = request.mode === 'navigate' || request.destination === 'document';
    const stop = async (why) => { await tell({ t: 'arena-sw-stop', path: rel, why }); return nav ? stopPage(why, rel) : new Response(`stopped: ${why}`, { status: 409, headers: { 'x-arena-sw': 'stopped' } }); };
    // kanban #5208: the node did not answer (or answered with an error) - not a file outside the release
    const down = async (why) => { await tell({ t: 'arena-sw-stop', path: rel, why, down: true }); return nav ? downPage(why, rel, (cfg && cfg.back) || null) : new Response(`unreachable: ${why}`, { status: 503, headers: { 'x-arena-sw': 'unreachable' } }); };
    const cfg = config || await load();
    if (!cfg || !cfg.files) { const why = 'this browser has no verified release for this node - open it through the login page'; if (!nav) return stop(why); await tell({ t: 'arena-sw-stop', path: rel, why }); return reloginPage(rel); }   // kanban #5129
    const want = cfg.files[rel];
    const silentMs = Number(opts.silentMs) || SILENT_MS;
    const again = async () => { if (opts.refreshed) return null; const next = await refresh(cfg, fetcher, silentMs); return next && (!want || !next.files[rel] || next.files[rel].sha256 !== want.sha256) ? answer(request, { fetcher, config: next, files, ...opts, refreshed: true }) : null; };
    if (!want) return (await again()) || stop('the signed release does not list this file');
    // A FILE VERIFIED BEFORE IS SERVED FROM THIS BROWSER (kanban #4531, measured on seat 2's /site/: a reload took 3.4-5.7 s to the page's
    // DOMContentLoaded - every file fetched again with no-cache and hashed): kept by its sha256 in Cache Storage, and hashed again before it
    // is served (a page of this origin outside the guard could have written the cache); a miss or other bytes go to the node as before
    const store = files && typeof caches !== 'undefined' ? await caches.open(FILES).catch(() => null) : null;
    const key = `${base}__sha256/${want.sha256}`;
    let bytes = null, r = null;
    if (store) { try { const hit = await store.match(key); if (hit) { const b = await hit.arrayBuffer(); if (b.byteLength === want.size && await sha256(b) === want.sha256) { bytes = b; r = hit; } } } catch { bytes = null; } }
    const fromCache = !!bytes;
    if (!bytes) {
      let file;
      try { file = await fetchFile(fetcher, url.href, silentMs, { cache: 'default' }); } catch (e) { return down(`the node did not answer (${(e && e.message) || e})`); }
      if (!file) return down('the node fell silent');   // kanban #7540
      r = file.r;
      if (!r.ok) return down(`the node answered ${r.status}`);
      bytes = file.bytes;
      const got = await sha256(bytes);
      // kanban #4894: no signature by the node navigated to, no bytes; a signed answer the list does not name is kept as evidence
      const signed = await signedBy(r.headers.get(SIGNED_HEADER), { node: cfg.node, origin: self.location.origin, path: base + rel, bodyHash: got, nowMs: Date.now() });
      if (!signed.ok && SIGNED_REQUIRED) return stop(`the node did not sign this file: ${signed.why}`);
      if (bytes.byteLength !== want.size || got !== want.sha256) { const r2 = await again(); if (r2) return r2; }
      if (!signed.ok && (bytes.byteLength !== want.size || got !== want.sha256)) return stop(`its bytes are not the signed ones (sha256 ${got.slice(0, 16)}…, the release says ${want.sha256.slice(0, 16)}…)`);
      if (bytes.byteLength !== want.size || got !== want.sha256) {
        const ev = await keepEvidence(cfg, signed.tuple, { fetcher, sleep: opts.sleep });
        ev.sending.catch(() => 0); if (opts.onReport) opts.onReport(ev.sending); else if (opts.event && opts.event.waitUntil) opts.event.waitUntil(ev.sending);
        why_ = `its bytes are not the signed ones (sha256 ${got.slice(0, 16)}…, the release says ${want.sha256.slice(0, 16)}…); the node's signature over them is kept as evidence`;
        await tell({ t: 'arena-sw-stop', path: rel, why: why_, notice: NOTICE });
        return nav ? stopPage(why_, rel, { back: cfg.back, item: ev.item }) : new Response(`stopped: ${why_}`, { status: 409, headers: { 'x-arena-sw': 'stopped' } });
      }
    }
    const h = new Headers(); for (const k of ['content-type', 'content-security-policy', 'x-content-type-options']) { const v = r.headers.get(k); if (v) h.set(k, v); }
    h.set('x-arena-sw', fromCache ? 'verified-kept' : 'verified'); h.set('cache-control', 'no-store');
    if (store && !fromCache) { try { await store.put(key, new Response(bytes.slice(0), { status: 200, headers: h })); } catch { /* not kept: served all the same */ } }
    const login = rel === 'index.html' && cfg.staged === true ? loginOriginOf(cfg.back) : null;
    if (login) h.set('content-security-policy', framedBy(h.get('content-security-policy'), login));
    return new Response(bytes, { status: 200, headers: h });
  };
  /** The login page's configuration (through verify-sw.html): the signed list, the release, this script's sha256. */
  const trustOf = (t) => { if (!t || typeof t !== 'object') return null; const keys = (Array.isArray(t.keys) ? t.keys : []).map((k) => String(k).toLowerCase()).filter((k) => /^[0-9a-f]{64}$/.test(k)).slice(0, 8);
    const threshold = Number(t.threshold); if (!keys.length || !Number.isInteger(threshold) || threshold < 1 || threshold > keys.length) return null;
    return { keys, threshold, devMark: /^[0-9a-f]{64}$/.test(String(t.devMark || '')) ? String(t.devMark) : null }; };
  const configure = async (msg) => {
    const files = parseList(msg.list);
    if (!/^[0-9a-f]{64}$/.test(String(msg.selfHash))) throw new Error('no sha256 for the guard itself');
    const mine = await ownHash();
    if (mine !== msg.selfHash) throw new Error(`this guard's bytes are not the ones the login page checked (${mine.slice(0, 16)}…)`);
    if (!files['verify-sw.js'] || files['verify-sw.js'].sha256 !== msg.selfHash) throw new Error('the signed list does not name this guard');
    // kanban #4894: the key of the node the player was sent to (every file must carry its signature), the release's files and the seats
    // evidence goes to, the login page it is handed back to (no payout target: reporting earns nothing)
    if (SIGNED_REQUIRED && !/^[0-9a-f]{64}$/.test(String(msg.node || ''))) throw new Error('the login page named no node key for this node');
    const h64 = (x) => (/^[0-9a-f]{64}$/.test(String(x || '')) ? String(x) : null);
    const seats = (Array.isArray(msg.seats) ? msg.seats : []).map(String).filter((u) => /^https:\/\/[^/]+$/.test(u) && u !== self.location.origin).slice(0, 16);
    const cfg = { files, release: String(msg.release || ''), bundle: String(msg.bundle || ''), selfHash: msg.selfHash, atMs: Date.now(), node: String(msg.node || ''), releaseId: h64(msg.releaseId),
      list: String(msg.list), sums: typeof msg.sums === 'string' && msg.sums.length <= 65536 ? msg.sums : null, sigs: typeof msg.sigs === 'string' && msg.sigs.length <= 8192 ? msg.sigs : null,
      back: /^https:\/\/[^\s#]+$/.test(String(msg.back || '')) ? String(msg.back) : null, seats,
      // kanban #5121b: the release keys the login page checked this release with - a newer release of this node is taken only under them
      trust: trustOf(msg.trust),
      // kanban #8110: only when the lobby stands in the login page's frame (verify-sw.html); no key otherwise
      ...(msg.staged === true ? { staged: true } : {}) };
    await save(cfg);
    return { t: 'arena-sw-ready', files: Object.keys(files).length, release: cfg.release, bundle: cfg.bundle, selfHash: mine, node: cfg.node };
  };
  const ownHash = async () => sha256(await (await fetch(self.location.href, { cache: 'no-store', credentials: 'omit' })).arrayBuffer());
  /** A new version installs only if its bytes are the ones the login page last named (or none was named yet). */
  const installCheck = async () => { const cfg = await load(); if (!cfg) return true; const h = await ownHash(); if (h !== cfg.selfHash) { await tell({ t: 'arena-sw-stop', path: 'verify-sw.js', why: 'a changed guard was refused' }); throw new Error('changed guard refused'); } return true; };
  /** The evidence this browser keeps (kanban #4894). */
  const evidence = async () => { try { const c = await caches.open(EVIDENCE); const r = await c.match('list'); const l = r ? await r.json() : []; return Array.isArray(l) ? l : []; } catch { return []; } };
  return { parseList, answer, configure, refresh, installCheck, scopePath, stopPage, downPage, schnorrVerify, servedFileDigest, signedBy, evidence };
})();
if (typeof self !== 'undefined' && typeof self.addEventListener === 'function' && !self.ARENA_SW_TEST) {
  self.addEventListener('install', (e) => e.waitUntil(ARENA_SW.installCheck().then(() => self.skipWaiting())));
  self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));
  self.addEventListener('fetch', (e) => {
    const url = new URL(e.request.url);
    if (url.origin !== self.location.origin || !url.pathname.startsWith(ARENA_SW.scopePath()) || e.request.method !== 'GET') return;
    if (url.pathname.endsWith('/verify-sw.js') || url.pathname.endsWith('/verify-sw.html')) return;   // the guard and its registrar: checked by the login page
    e.respondWith(ARENA_SW.answer(e.request, { event: e }));
  });
  self.addEventListener('message', (e) => {
    if (!e.data || e.data.t !== 'arena-sw-config') return;
    const port = e.ports && e.ports[0];
    ARENA_SW.configure(e.data).then((r) => port && port.postMessage(r), (err) => port && port.postMessage({ t: 'arena-sw-refused', why: String((err && err.message) || err) }));
  });
}
if (typeof module !== 'undefined') module.exports = ARENA_SW;
