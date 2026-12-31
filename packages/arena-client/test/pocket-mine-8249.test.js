// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #8249: the page's question before a paid press - may a stake be paid out of this tab's pocket?
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const page = readFileSync(new URL('../../../src/arena-ui/index.html', import.meta.url), 'utf8');
const MINE = 'ab'.repeat(32), NEXT = 'cd'.repeat(32), PLAYER = '12'.repeat(32);
/** The page's function over a fake pocket module and fake storages. `writes`: every write to either storage. */
function lift({ pocket, player = PLAYER, phrase = MINE, list } = {}) {
  const at = page.match(/^( *)window\.ARENA_POCKET_MINE = async[\s\S]*?\n\1\};\n/m);
  assert.ok(at, 'the page has ARENA_POCKET_MINE');
  const writes = [], kept = list === undefined ? [{ hex: MINE, from: 'pocket', ...(player ? { player } : {}) }] : list;
  const store = (m) => ({ getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => writes.push([k, v]), removeItem: (k) => writes.push([k]) });
  const session = new Map([['arena.player.seed', phrase]]), local = new Map([['arena.seeds', JSON.stringify(kept)]]);
  const window = pocket ? { ARENA_POCKET: pocket } : {};
  new Function('window', 'sessionStorage', 'vault', at[0])(window, store(session), () => store(local));
  return { ask: window.ARENA_POCKET_MINE, writes, session };
}
/** `says(n)`: what `owns` answers at its n-th ask. */
function wallet({ connected = true, says = () => true } = {}) {
  const w = { readies: [], asks: [] };
  w.ready = async (ms) => { w.readies.push(ms); return connected ? { ok: true } : { ok: false, why: 'the wallet is not connected yet' }; };
  w.owns = (hex) => { w.asks.push(hex); return says(w.asks.length); };
  return w;
}

test('#8249 a pocket that names a player, the wallet frame never connects: not ok, the frame was asked, nothing written', async () => {
  const w = wallet({ connected: false }), p = lift({ pocket: w });
  assert.deepEqual(await p.ask(5, 5), { ok: false, why: 'the wallet is not connected yet' });
  assert.deepEqual([w.readies, w.asks, p.writes], [[5], [], []]);
});

test('#8249 connected and the pocket is this player\'s: ok at once', async () => {
  const w = wallet(), p = lift({ pocket: w });
  assert.deepEqual(await p.ask(5, 5), { ok: true });
  assert.deepEqual([w.asks, p.writes], [[MINE], []]);
});

test('#8249 connected, the wallet says so only at the third ask: ok', async () => {
  const w = wallet({ says: (n) => n >= 3 }), p = lift({ pocket: w });
  assert.deepEqual(await p.ask(5, 5000), { ok: true });
  assert.equal(w.asks.length, 3);
});

test('#8249 connected, the wallet never says so: not ok once the time is up', async () => {
  const w = wallet({ says: () => false }), p = lift({ pocket: w });
  assert.deepEqual(await p.ask(5, 1), { ok: false, why: 'the wallet has not said that this pocket is yours' });
  assert.deepEqual(p.writes, []);
});

test('#8249 the tab takes another phrase while it waits: not ok', async () => {
  let p; const w = wallet({ says: (n) => { if (n === 1) p.session.set('arena.player.seed', NEXT); return n > 1; } });
  p = lift({ pocket: w });
  assert.equal((await p.ask(5, 5000)).ok, false);
});

test('#8249 a throw from the frame: not ok, with its words', async () => {
  const p = lift({ pocket: { ready: async () => { throw new Error('the frame is gone'); }, owns: () => true } });
  assert.deepEqual(await p.ask(5, 5), { ok: false, why: 'the frame is gone' });
});

test('#8249 a pocket that names nobody, and a phrase that is no pocket: ok, the frame is not asked', async () => {
  for (const o of [{ player: null }, { player: 'x' }, { list: [] }, { list: [{ hex: MINE, from: 'page', player: PLAYER }] }, { phrase: NEXT }]) {
    const w = wallet({ connected: false }), p = lift({ ...o, pocket: w });
    assert.deepEqual(await p.ask(5, 5), { ok: true }, JSON.stringify(o));
    assert.deepEqual(w.readies, []);
  }
});

test('#8249 no pocket module: ok', async () => {
  assert.deepEqual(await lift().ask(5, 5), { ok: true });
});

test('#8249 the frame connects after 30 s: ok, and `say` was called once', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const w = wallet(), said = [], p = lift({ pocket: w });
  w.ready = (ms) => { w.readies.push(ms); return new Promise((go) => setTimeout(() => go({ ok: true }), 30000)); };
  const going = p.ask(undefined, undefined, (x) => said.push(x));
  t.mock.timers.tick(999); assert.equal(said.length, 0);
  t.mock.timers.tick(1); assert.deepEqual(said, ['Waiting for your wallet to answer ...']);
  t.mock.timers.tick(29000);
  assert.deepEqual(await going, { ok: true });
  assert.deepEqual([w.readies, said.length, p.writes], [[90000], 1, []]);
});

test('#8249 connected at once: `say` is not called', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const said = [], p = lift({ pocket: wallet() });
  assert.deepEqual(await p.ask(undefined, undefined, (x) => said.push(x)), { ok: true });
  t.mock.timers.tick(5000);
  assert.deepEqual(said, []);
});
