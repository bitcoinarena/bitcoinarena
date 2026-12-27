// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE LOBBY AROUND A WALLET FRAME THAT LOADS ITSELF AGAIN (kanban #6823): it says so instead of an old balance, asks of the document before are answered at once, nothing is staked
// meanwhile, no round key of this tab is taken for the frame's, and when the frame is back the balance is read again.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mountWalletFrame, WALLET_FRAME_PROTO, WALLET_FRAME_KEY, WALLET_LOGIN_KEY, WALLET_STOPPED, WALLET_STOPPED_AGAIN } from '../src/wallet-frame.js';
import { startPocketLobby, pocketMode, POCKET_SEED_FROM } from '../src/pocket-lobby.js';

const LOGIN = 'https://arena-verify.github.io', wait = (ms) => new Promise((ok) => setTimeout(ok, ms));
const storageOf = (o = {}) => { const m = new Map(Object.entries(o)); return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => { m.set(k, String(v)); }, removeItem: (k) => { m.delete(k); }, key: (i) => [...m.keys()][i] ?? null, get length() { return m.size; } }; };
function lobby() {
  const hears = [], asked = [], shown = [], frame = { postMessage: (m) => asked.push(m) };
  const say = (d) => { for (const f of hears) f({ source: frame, origin: LOGIN, data: { proto: WALLET_FRAME_PROTO, ...d } }); }, state = (d) => say({ t: 'state', ms: 1, ...d });
  const win = { addEventListener: (n, f) => { if (n === 'message') hears.push(f); } }, el = { style: {}, setAttribute() {}, contentWindow: frame }, doc = { createElement: () => el, body: { appendChild() {} } };
  const local = storageOf({ [WALLET_FRAME_KEY]: `${LOGIN}/wallet.html`, [WALLET_LOGIN_KEY]: `${LOGIN}/verify.html` }), session = storageOf({ 'arena.player.seed': '05'.repeat(32), 'arena.player.seed.from': POCKET_SEED_FROM });
  const P = startPocketLobby({ win, doc, session, local, onBalance: (b) => shown.push(b), everyMs: 3_600_000, mount: (o) => mountWalletFrame({ ...o, win }) });
  const answer = (name, r) => { const at = asked.findLastIndex((m) => m.ask === name); assert.ok(at >= 0, `${name} asked`); say({ id: asked.splice(at, 1)[0].id, ...r }); };
  return { P, state, asked, shown, answer, session, local };
}
const start = async () => { const l = lobby(); assert.ok(l.P, `pocket mode ${pocketMode({ session: l.session, local: l.local })}`); l.state({ paired: true, hoster: 'aa' }); await wait(5); l.answer('balance', { ok: true, mainMsat: '9900000' }); await wait(5); assert.equal(l.shown.at(-1).mainMsat, '9900000'); return l; };

test('the frame says its wallet stopped, loads again and is back', async (t) => {
  const l = await start(); t.after(() => l.P.stop());
  const open = l.P.key('00', 0), t0 = Date.now(); let said = null; open.then((r) => { said = r; });
  l.state({ paired: false, stopped: WALLET_STOPPED }); await wait(5);
  assert.deepEqual([l.shown.at(-1).ok, l.shown.at(-1).stopped, l.shown.at(-1).why], [false, true, WALLET_STOPPED]); assert.equal(said, null, 'the old document may still answer: a payment');
  assert.equal((await l.P.fund({ contractHex: '00', needMsat: 1n })).why, WALLET_STOPPED); await assert.rejects(l.P.sessionSecret('ab'.repeat(32)), { message: WALLET_STOPPED }); await assert.rejects(l.P.framedKeys(), { message: WALLET_STOPPED });
  assert.match((await l.P.mount.client.hello()).why, /^the wallet did not answer: /);
  l.state({ paired: false, wantsSealed: true, fresh: true }); assert.equal((await open).ok, false); assert.match(said.why, /did not answer/); assert.ok(Date.now() - t0 < 1000, 'not after 90 s'); assert.equal(l.P.state.stopped, WALLET_STOPPED);
  let ready = false; const r = l.P.ready(5000).then((x) => { ready = x.ok; return x; }); await wait(20); assert.equal(ready, false, 'waits for the frame'); l.state({ paired: true, hoster: 'aa' }); assert.equal((await r).ok, true);
  await wait(5); l.answer('balance', { ok: true, mainMsat: '9900000' }); await wait(5); assert.equal(l.shown.at(-1).mainMsat, '9900000'); assert.equal(l.P.state.stopped, null);
});
test('it could not be opened: the words stay, and only our own words are ever shown', async (t) => {
  const l = await start(); t.after(() => l.P.stop()); l.state({ paired: false, stopped: 'anything else' }); assert.equal(l.P.state.stopped, WALLET_STOPPED_AGAIN); assert.equal((await l.P.ready(20)).why, WALLET_STOPPED_AGAIN);
});
test('after the reload the browser wants a tap: that is said, not the wait', async (t) => {
  const l = await start(); t.after(() => l.P.stop()); l.state({ paired: false, stopped: WALLET_STOPPED }); l.state({ paired: false, fresh: true }); l.state({ paired: false, needsTap: true }); assert.match((await l.P.ready(20)).why, /Connect your wallet/);
});
