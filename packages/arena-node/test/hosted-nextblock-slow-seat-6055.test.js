// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #6055, live 2026-12-21 22:32Z: a file a running game asked for was not answered within 3 s, the tab moved to another seat, the stake was forfeit.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { createHash } from 'node:crypto';

const SHELL = readFileSync(new URL('../../../tools/hosted-nextblock/shell.js', import.meta.url), 'utf8');
const W = {}; runInNewContext(SHELL, { window: W, URL, btoa, globalThis: W, setTimeout, clearTimeout, setInterval, clearInterval, AbortController, Promise });
const { anySeatFile, filesFrom } = W.NB_HOSTED;
const good = new TextEncoder().encode('a level file'), hex = (b) => createHash('sha256').update(Buffer.from(b)).digest('hex');
const sha = (b) => Promise.resolve(hex(b)), H = hex(good), P = '/asset/' + H, S = [1, 2, 3].map((n) => `https://seat${n}.example`);
const ok = (b = good) => new Response(b, { status: 200, headers: { 'content-type': 'application/octet-stream' } });
/** `does` by origin: ms until the answer, a Response maker, or an Error. */
const net = (does) => { const asked = []; return { asked, fetcher: async (url) => { const o = new URL(url).origin; asked.push(o); const d = does[o]; await new Promise((r) => setTimeout(r, d.ms || 0)); if (d.err) throw d.err; return d.say(); } }; };

test('a slow seat: the next one is asked, the game stays where it is', async () => {
  const n = net({ [S[0]]: { ms: 5000, say: ok }, [S[1]]: { say: ok }, [S[2]]: { say: ok } }), t = Date.now();
  const got = await anySeatFile(S, P, H, n.fetcher, sha, 100, 2000, 9000);
  assert.equal(got.at, S[1]); assert.equal(Buffer.from(got.b).toString(), 'a level file'); assert.ok(Date.now() - t < 1000); assert.deepEqual(n.asked, S.slice(0, 2));
});
test('slow but first: the seat that answers late still wins when the others have nothing', async () => {
  const n = net({ [S[0]]: { ms: 400, say: ok }, [S[1]]: { err: new TypeError('Failed to fetch') }, [S[2]]: { say: () => new Response('no', { status: 404 }) } });
  assert.equal((await anySeatFile(S, P, H, n.fetcher, sha, 50, 2000, 9000)).at, S[0]);
});
test('a quick seat is the only one asked; wrong bytes are never taken', async () => {
  const a = net({ [S[0]]: { say: ok } }); assert.equal((await anySeatFile(S, P, H, a.fetcher, sha, 100, 2000, 9000)).at, S[0]); assert.deepEqual(a.asked, [S[0]]);
  const b = net({ [S[0]]: { say: () => ok(new TextEncoder().encode('other')) }, [S[1]]: { say: ok }, [S[2]]: { say: ok } }); assert.equal((await anySeatFile(S, P, H, b.fetcher, sha, 100, 2000, 9000)).at, S[1]);
});
test('nobody has it, or nobody answers: null, and the old rule decides', async () => {
  const gone = net(Object.fromEntries(S.map((o) => [o, { err: new TypeError('Failed to fetch') }]))); assert.equal(await anySeatFile(S, P, H, gone.fetcher, sha, 50, 2000, 9000), null); assert.equal(gone.asked.length, 3);
  const mute = net(Object.fromEntries(S.map((o) => [o, { ms: 3000, say: ok }]))); assert.equal(await anySeatFile(S, P, H, mute.fetcher, sha, 20, 300, 9000), null);
});
/** A link shared by every open download: `perTick` bytes every 10 ms, split among them; a download ended by its signal takes none. */
function sharedLink(size, perTick) {
  const body = new Uint8Array(size).fill(7), openNow = new Set(), log = { asked: [], ended: 0, most: 0, sent: 0 };
  const t = setInterval(() => { for (const d of [...openNow]) d.give(Math.max(1, Math.floor(perTick / openNow.size))); }, 10);
  const fetcher = async (url, init) => {
    log.asked.push(new URL(url).origin);
    const stream = new ReadableStream({ start(c) {
      let at = 0; const d = { give(n) { const part = body.slice(at, at + n); at += part.length; log.sent += part.length; c.enqueue(part); if (at >= size) { openNow.delete(d); c.close(); } } };
      openNow.add(d); log.most = Math.max(log.most, openNow.size);
      init.signal.addEventListener('abort', () => { if (openNow.delete(d)) { log.ended++; c.error(new Error('ended')); } });
    } });
    return new Response(stream, { status: 200 });
  };
  return { fetcher, log, hash: hex(body), stop: () => clearInterval(t) };
}
test('a big file on a slow link: one seat is asked, one download, however long it takes', async () => {
  const L = sharedLink(60000, 400);   // 1.5 s of sending, against 100 ms of quiet and 300 ms to give up
  try {
    const got = await anySeatFile(S, '/asset/x', L.hash, L.fetcher, sha, 100, 300, 9000);
    assert.ok(got, 'the file never came'); assert.equal(got.b.byteLength, 60000);
    assert.deepEqual(L.log.asked, [S[0]]); assert.equal(L.log.most, 1); assert.equal(L.log.sent, 60000);
  } finally { L.stop(); }
});
test('a seat that only dribbles: the next is asked after longMs, and the dribble is ended', async () => {
  let ended = 0;
  const fetcher = async (url, init) => { if (!url.startsWith(S[0])) return ok();
    let t; return new Response(new ReadableStream({ start(c) { t = setInterval(() => c.enqueue(new Uint8Array(1)), 10); init.signal.addEventListener('abort', () => { clearInterval(t); ended++; c.error(new Error('ended')); }); } }), { status: 200 }); };
  const got = await anySeatFile(S, P, H, fetcher, sha, 100, 2000, 300);
  assert.equal(got.at, S[1]); assert.equal(ended, 1);
});
test('the shell asks this way once the game is up', () => {
  assert.match(SHELL, /if \(!W\.unityInstance\) return realFetch\(path, \{ cache: 'force-cache' \}\);[\s\S]{0,700}anySeatFile\(from, path, hash, realFetch, sha256hex, 3000, 30000, 60000\)/);
  assert.match(SHELL, /fromHoster\(r\.asset, r\.hash, url\)/);
  // a detailed model that no seat gives moves no running tab (kanban #6901); any other file still follows the rule of a hoster that is gone
  assert.match(SHELL, /if \(\/\(\^\|\\\/\)ServerData\\\/\/\.test\(url\)\) return modelOf\(path, hash\);/); assert.ok(!/moveOn/.test(SHELL.slice(SHELL.indexOf('var modelOf = '), SHELL.indexOf('var fromHoster = '))));
});

test('#6074 several seats behind one host: a running game asks each at its own path, where the file is; the bare host has none', async () => {
  const own = 'https://seat3.example', shared = 'https://shared.example', seats = [own, `${shared}/a`, 'wss://shared.example/b/', 'not an address'];
  const from = filesFrom(own, null, seats);
  assert.deepEqual([...from], [own, `${shared}/a`, `${shared}/b`], 'each door once, path kept');
  assert.deepEqual([...filesFrom(own, 'https://lobby.example', [own])], [own, 'https://lobby.example']);
  const asked = [], fetcher = async (url) => { asked.push(url); if (url.startsWith(own)) { await new Promise((r) => setTimeout(r, 3000)); return ok(); } if (url === `${shared}/a${P}`) return ok(); throw new TypeError('Failed to fetch'); };
  const got = await anySeatFile(from, P, H, fetcher, sha, 100, 2000, 9000);
  assert.equal(got.at, `${shared}/a`); assert.deepEqual(asked, [own + P, `${shared}/a${P}`]);
});
test('#6126 the world\'s files come from the seat the lobby loaded from, whoever hosts; when it does not answer or has other bytes, from the hoster', async () => {
  const lobby = 'https://files.example', own = 'https://seat3.example';
  assert.match(SHELL, /var from = LOBBY \? filesFrom\(LOBBY, location\.origin, seats\) : filesFrom\(location\.origin, null, seats\);/);
  const from = filesFrom(lobby, own, [own, 'https://seat4.example']); assert.deepEqual([...from], [lobby, own, 'https://seat4.example']);
  const by = (f) => { const asked = []; return { asked, go: anySeatFile(from, P, H, async (url) => { asked.push(url); return f(url); }, sha, 100, 2000, 9000) }; };
  const a = by(() => ok()); assert.equal((await a.go).at, lobby); assert.deepEqual(a.asked, [lobby + P]);
  const b = by((u) => (u.startsWith(lobby) ? new Promise(() => {}) : ok())); assert.equal((await b.go).at, own);
  const c = by((u) => (u.startsWith(lobby) ? new Response('other bytes') : ok())); assert.equal((await c.go).at, own);
});
test('#6126 a seat that trickles: after a while the next one is asked beside it, the first good bytes win, the other is ended', async () => {
  const size = 200000, slow = sharedLink(size, 200), fast = sharedLink(size, 20000), t = Date.now();   // 20 KB/s and 2 MB/s
  try {
    const got = await anySeatFile(S, '/asset/x', slow.hash, (u, i) => (u.startsWith(S[0]) ? slow : fast).fetcher(u, i), sha, 2000, 5000, 9000, 400, 100000);
    assert.equal(got.at, S[1]); assert.ok(Date.now() - t < 3000, `${Date.now() - t} ms`); assert.equal(slow.log.ended, 1); assert.deepEqual([...slow.log.asked, ...fast.log.asked], [S[0], S[1]]);
  } finally { slow.stop(); fast.stop(); }
});
test('#6126 a healthy seat on a line of 300 KB/s, seven files at once: it is asked alone, nothing comes twice', async () => {
  const L = sharedLink(90000, 3000);   // 7 files of 90 KB in some 2 s: about 43 KB/s each, 300 KB/s together
  try {
    const all = await Promise.all([1, 2, 3, 4, 5, 6, 7].map(() => anySeatFile(S, '/asset/x', L.hash, L.fetcher, sha, 2000, 5000, 9000, 400, 100000)));
    assert.ok(all.every((g) => g && g.at === S[0])); assert.deepEqual([...new Set(L.log.asked)], [S[0]]); assert.equal(L.log.asked.length, 7); assert.equal(L.log.ended, 0);
  } finally { L.stop(); }
});
