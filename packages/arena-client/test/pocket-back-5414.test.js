// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #5414: SATS ON THEIR WAY FROM THE LOBBY BACK TO THE MAIN WALLET are always in one of the two or in a record that hands them over again: a frame that restores its wallet
// for longer than the lobby waits, a tab closed in between, notes handed over twice, two tabs. The real lobby and frame parts over a federation that pays every note once.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import { walletFrameServer, walletFrameClient } from '../src/wallet-frame.js';
import { startPocketLobby, keepPocketSeed } from '../src/pocket-lobby.js';
import { toHex } from '../../arena-protocol/src/hash.js';

const LOGIN = 'https://arena-verify.github.io', SEAT = 'https://seat1.example', WELCOME = 3_000_000n, wait = (ms) => new Promise((ok) => setTimeout(ok, ms));
const storageOf = () => { const m = new Map(); return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => { m.set(k, String(v)); }, removeItem: (k) => { m.delete(k); }, key: (i) => [...m.keys()][i] ?? null, get length() { return m.size; }, keys: () => [...m.keys()] }; };
const realNow = Date.now.bind(Date); let shift = 0; Date.now = () => realNow() + shift;

// the federation, a main wallet that may still be restored, and the node's storage
function scene() {
  shift = 0; const notes = new Map(), local = storageOf(); local.setItem('arena.wallet.frame', `${LOGIN}/wallet.html`); local.setItem('arena.wallet.login', `${LOGIN}/verify.html`);
  const walletOf = (msat) => { const w = { msat, sends: new Map(), took: new Set(), balanceMsat: async () => String(w.msat),
    sendEcash: async (m, key) => { const ecash = `n${notes.size}-${Math.random()}`; w.msat -= BigInt(m); notes.set(ecash, BigInt(m)); w.sends.set(key, ecash); return JSON.stringify({ ecash, msat: String(m) }); },
    sentEcash: async (key) => JSON.stringify(w.sends.has(key) ? { ecash: w.sends.get(key), msat: String(notes.get(w.sends.get(key))) } : null),
    receiveEcash: async (e) => { if (w.took.has(e)) return '{"state":"AlreadyReceived"}'; w.took.add(e); if (w.slow) await w.slow; if (!(notes.get(e) > 0n)) return '{"state":"Rejected"}'; w.msat += notes.get(e); notes.set(e, 0n); return '{"state":"Success"}'; } }; return w; };
  const main = walletOf(0n); main.restoring = () => (main.busy ? 'Your wallet is being restored on this device' : null);
  const frame = (n) => { const sk = new Uint8Array(32).fill(n); return walletFrameServer({ nodes: [{ node: '01'.repeat(32), endpoint: SEAT }], parentOrigin: SEAT, wallet: main, verify: () => false, committeeOf: async () => ({ ok: false }), identity: { pubkey: schnorr.getPublicKey(sk), sign: (d) => schnorr.sign(d, sk) } }); };
  // one tab of the lobby; `lose` drops the frame's answers to `receive` (the lobby gives up after 300 ms)
  const tab = (msat = 0n, { account = 9, lose = () => false } = {}) => {
    let on; const server = frame(account), win = { postMessage: (m) => { server.handle(m, SEAT).then((r) => { if (!(m.ask === 'receive' && lose())) on({ source: win, origin: LOGIN, data: r }); }); } }, session = storageOf(); keepPocketSeed(session);
    const client = walletFrameClient(win, `${LOGIN}/x`, { listen: (f) => { on = f; }, ms: 300, longMs: 300 });
    const curve = { pointX: (sk) => schnorr.getPublicKey(sk), verify: () => false }, p = startPocketLobby({ win: {}, doc: {}, session, local, curveOf: () => curve, everyMs: 40, mount: () => ({ client, state: { paired: true }, ready: Promise.resolve() }) });
    const w = walletOf(msat); return { p, w, sweep: () => p.sweep({ haveMsat: w.msat, wallet: w, send: async (m) => JSON.parse(await w.sendEcash(String(m), 'x')).ecash }) };   // `send`: what the page handed over before
  };
  const whole = () => main.msat + [...notes.values()].reduce((a, b) => a + b, 0n), kept = () => local.keys().filter((k) => k.startsWith('arena.pocket.back.'));
  return { main, tab, notes, local, kept, whole };
}
const shown = (t, main) => t.w.msat + (t.p.onWay ? t.p.onWay() : 0n) + (t.p.balance() && t.p.balance().ok ? BigInt(t.p.balance().mainMsat) : 0n);

test('the main wallet is still being restored: no note leaves the lobby, the welcome stays shown, and it goes over once the restore is done', async () => {
  const s = scene(); s.main.busy = true; const t = s.tab(WELCOME), at = realNow(), r = await t.sweep(); assert.equal(r.ok, false); assert.equal(r.restoring, true, r.why); assert.ok(realNow() - at < 250, 'said at once');
  assert.deepEqual([t.w.msat, s.notes.size], [WELCOME, 0]); await wait(100); assert.equal(shown(t), WELCOME);
  s.main.busy = false; assert.equal((await t.sweep()).ok, true); await wait(100); assert.deepEqual([t.w.msat, s.main.msat, s.kept().length], [0n, WELCOME, 0]); assert.equal(shown(t), WELCOME); t.p.stop();
});
test('the frame is slower than the lobby waits: the notes are kept and shown, handed over again, and paid once', async () => {
  const s = scene(), t = s.tab(WELCOME); let go; s.main.slow = new Promise((ok) => { go = ok; }); const r = await t.sweep(); assert.equal(r.ok, false); assert.equal(s.kept().length, 1); assert.equal(shown(t), WELCOME, 'never as missing');
  go(); s.main.slow = null; await wait(600); assert.deepEqual([s.main.msat, s.kept().length], [WELCOME, 0]); assert.equal(shown(t), WELCOME); t.p.stop();
});
test('the tab closed before the frame took the notes: the next tab hands them over at its connect', async () => {
  const s = scene(), t = s.tab(WELCOME), sent = t.w.sendEcash; let cut = true; s.main.receiveEcash = ((f) => async (e) => { if (cut) throw new Error('the frame is gone'); return f(e); })(s.main.receiveEcash);
  t.w.sendEcash = sent; assert.equal((await t.sweep()).ok, false); t.p.stop(); assert.equal(s.main.msat, 0n); cut = false; shift += 400_000;
  const next = s.tab(); await wait(300); assert.deepEqual([s.main.msat, s.kept().length], [WELCOME, 0]); assert.equal(shown(next), WELCOME); next.p.stop();
});
test('the tab closed in the very send: the wallet that made it names the notes, and they go over', async () => {
  const s = scene(), t = s.tab(WELCOME), set = s.local.setItem; s.local.setItem = (k, v) => { if (k.startsWith('arena.pocket.back.') && /"kept"/.test(v)) throw new Error('closed'); set(k, v); }; const rec = t.w.receiveEcash; t.w.receiveEcash = async () => { throw new Error('closed'); };
  t.p.stop(); s.main.receiveEcash = ((f) => async (e) => { if (!shift) throw new Error('closed'); return f(e); })(s.main.receiveEcash); await t.sweep(); s.local.setItem = set; t.w.receiveEcash = rec; assert.equal(s.kept().length, 1);
  shift += 400_000; assert.equal((await t.sweep()).ok, true); assert.deepEqual([s.main.msat, s.kept().length], [WELCOME, 0]);
});
test('the frame took them and its answer was lost: handed over twice, paid once, and nothing is said as lost', async () => {
  const s = scene(); let lost = true; const t = s.tab(WELCOME, { lose: () => lost }); assert.equal((await t.sweep()).ok, false); assert.equal(s.main.msat, WELCOME); lost = false; await wait(500);
  assert.deepEqual([s.main.msat, s.kept().length], [WELCOME, 0]); assert.equal(shown(t), WELCOME); t.p.stop();
});
test('two tabs hand the same kept notes over at once: paid once', async () => {
  const s = scene(); let lost = true; const t = s.tab(WELCOME, { lose: () => lost }); s.main.receiveEcash = ((f) => async (e) => { if (lost) throw new Error('away'); return f(e); })(s.main.receiveEcash); await t.sweep(); lost = false;
  const [a, b] = [s.tab(), s.tab()]; await wait(500); assert.deepEqual([s.main.msat, s.kept().length], [WELCOME, 0]); for (const x of [t, a, b]) x.p.stop();
});
test('another account at the same node neither gets nor sees them', async () => {
  const s = scene(), t = s.tab(WELCOME); s.main.receiveEcash = ((f) => async (e) => { if (s.main.away) throw new Error('away'); return f(e); })(s.main.receiveEcash); s.main.away = true; await t.sweep(); t.p.stop(); s.main.away = false; shift += 400_000;
  const other = s.tab(0n, { account: 8 }); await wait(300); assert.equal(s.kept().length, 1); assert.equal(other.p.onWay(), 0n); other.p.stop();
});
test('#6892 the federation has the notes, the main wallet still makes its own of them: the balance shown never drops, and never rises above what he has', async () => {
  const s = scene(), t = s.tab(20_000n); s.main.msat = 9_880_000n; await wait(100); const seen = new Set([shown(t)]), take = s.main.receiveEcash; let landed = false;
  s.main.receiveEcash = async (e) => { const before = s.main.msat, r = await take(e), came = s.main.msat - before; if (came > 0n) { s.main.msat = before; setTimeout(() => { landed = true; s.main.msat += came; }, 250); } return r; };   // Success at once, counted a while later
  assert.equal((await t.sweep()).ok, true); assert.equal(s.kept().length, 0); for (let i = 0; i < 50; i++) { seen.add(shown(t)); await wait(10); }
  assert.ok(landed); assert.deepEqual([...seen], [9_900_000n]); assert.equal(t.p.onWay(), 0n, 'in the wallet: no longer on its way'); t.p.stop();
});
test('#6892 notes the wallet had taken at an earlier hand-over are not counted beside its balance, and none is on its way for ever', async () => {
  const s = scene(); let lost = true; const t = s.tab(20_000n, { lose: () => lost }); s.main.msat = 9_880_000n; assert.equal((await t.sweep()).ok, false); assert.equal(s.main.msat, 9_900_000n); lost = false; const seen = new Set();
  for (let i = 0; i < 60; i++) { if (!s.kept().length) seen.add(shown(t)); await wait(10); } assert.deepEqual([...seen], [9_900_000n]); t.p.stop();
  const u = scene(), v = u.tab(20_000n); u.main.msat = 9_880_000n; const take = u.main.receiveEcash; u.main.receiveEcash = async (e) => { const was = u.main.msat, r = await take(e); u.main.msat = was; return r; };   // it never arrives
  await wait(100); await v.sweep(); await wait(60); assert.equal(shown(v), 9_900_000n); shift += 61_000; assert.equal(shown(v), 9_880_000n, 'the balance as the wallet says it after a minute'); v.p.stop();
});
