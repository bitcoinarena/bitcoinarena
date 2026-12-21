// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #6055, live 2026-12-21 22:32Z: a file a running game asked for was not answered within 3 s, the tab moved to another seat, the stake was forfeit.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { createHash } from 'node:crypto';

const SHELL = readFileSync(new URL('../../../tools/hosted-nextblock/shell.js', import.meta.url), 'utf8');
const W = {}; runInNewContext(SHELL, { window: W, URL, btoa, globalThis: W, setTimeout, clearTimeout, Promise });
const { anySeatFile } = W.NB_HOSTED;
const good = new TextEncoder().encode('a level file'), hex = (b) => createHash('sha256').update(Buffer.from(b)).digest('hex');
const sha = (b) => Promise.resolve(hex(b)), H = hex(good), P = '/asset/' + H, S = [1, 2, 3].map((n) => `https://seat${n}.example`);
const ok = (b = good) => new Response(b, { status: 200, headers: { 'content-type': 'application/octet-stream' } });
/** `does` by origin: ms until the answer, a Response maker, or an Error. */
const net = (does) => { const asked = []; return { asked, fetcher: async (url) => { const o = new URL(url).origin; asked.push(o); const d = does[o]; await new Promise((r) => setTimeout(r, d.ms || 0)); if (d.err) throw d.err; return d.say(); } }; };

test('a slow seat: the next one is asked, the game stays where it is', async () => {
  const n = net({ [S[0]]: { ms: 5000, say: ok }, [S[1]]: { say: ok }, [S[2]]: { say: ok } }), t = Date.now();
  const got = await anySeatFile(S, P, H, n.fetcher, sha, 100, 2000);
  assert.equal(got.at, S[1]); assert.equal(Buffer.from(got.b).toString(), 'a level file'); assert.ok(Date.now() - t < 1000); assert.deepEqual(n.asked, S.slice(0, 2));
});
test('slow but first: the seat that answers late still wins when the others have nothing', async () => {
  const n = net({ [S[0]]: { ms: 400, say: ok }, [S[1]]: { err: new TypeError('Failed to fetch') }, [S[2]]: { say: () => new Response('no', { status: 404 }) } });
  assert.equal((await anySeatFile(S, P, H, n.fetcher, sha, 50, 2000)).at, S[0]);
});
test('a quick seat is the only one asked; wrong bytes are never taken', async () => {
  const a = net({ [S[0]]: { say: ok } }); assert.equal((await anySeatFile(S, P, H, a.fetcher, sha, 100, 2000)).at, S[0]); assert.deepEqual(a.asked, [S[0]]);
  const b = net({ [S[0]]: { say: () => ok(new TextEncoder().encode('other')) }, [S[1]]: { say: ok }, [S[2]]: { say: ok } }); assert.equal((await anySeatFile(S, P, H, b.fetcher, sha, 100, 2000)).at, S[1]);
});
test('nobody has it, or nobody answers: null, and the old rule decides', async () => {
  const gone = net(Object.fromEntries(S.map((o) => [o, { err: new TypeError('Failed to fetch') }]))); assert.equal(await anySeatFile(S, P, H, gone.fetcher, sha, 50, 2000), null); assert.equal(gone.asked.length, 3);
  const mute = net(Object.fromEntries(S.map((o) => [o, { ms: 3000, say: ok }]))); assert.equal(await anySeatFile(S, P, H, mute.fetcher, sha, 20, 300), null);
});
test('the shell asks this way once the game is up', () => {
  assert.match(SHELL, /if \(!W\.unityInstance\) return realFetch\(path, \{ cache: 'force-cache' \}\);[\s\S]{0,700}anySeatFile\(from, path, hash, realFetch, sha256hex, 3000, 30000\)/);
  assert.match(SHELL, /fromHoster\(r\.asset, r\.hash\)/);
});
