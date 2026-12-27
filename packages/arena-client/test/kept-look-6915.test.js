// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #6915 (2026-12-23): 3,000 test sats were gone. The browser was ended hard 36 s after "Success" and had not saved the wallet's writes since; the federation had taken the welcome's notes, so
// the next page's receive was "Rejected", read as spent elsewhere. The page's own wallet store under a stand-in of the lock client, which writes the rows measured on the shipped one 2026-12-23
// (2c the operation, a1/a2 its running and ended steps); every write is kept in order, and the disk after a hard end is the first n of them, the rows of one commit of the lock client together.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as E from '../src/ecash-transfer.js';
import * as L from '../src/page-lock.js';
import { sha256 } from '../../arena-protocol/src/hash.js';

L.setElsewhereSettleMs(2);
const fed = new Uint8Array(32).fill(0x68), seed = new Uint8Array(32).fill(0x24), hex = (b) => Buffer.from(b).toString('hex'), F = hex(fed), INVITE = 'fed11qgqpw9thwvaz7te3xgmjuvpwxqhrzw' + 'q'.repeat(20), wait = (ms) => new Promise((r) => setTimeout(r, ms));
const KEY = `${E.ECASH_PENDING_PREFIX}${F.slice(0, 16)}.1.welcome`, NOTE = 'fedimint0123456789abcdef', OTHER = 'fedimintvvvv456789abcdef', M = 3000000;
const opOf = (e) => { const out = []; let buf = 0, bits = 0; for (const c of e.slice(8)) { buf |= '0123456789abcdefghijklmnopqrstuv'.indexOf(c) << bits; bits += 5; while (bits >= 8) { out.push(buf & 255); buf >>= 8; bits -= 8; } } return hex(sha256(Uint8Array.from(out))); };
const disk = (from = []) => { const m = new Map(from), log = []; return { m, log, get length() { return m.size; }, key: (i) => [...m.keys()][i] ?? null, getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => { m.set(k, String(v)); log.push([k, String(v)]); }, removeItem: (k) => { m.delete(k); log.push([k, null]); } }; };
const after = (d, n) => { const x = disk(); for (const [k, v] of d.log.slice(0, n)) (v === null ? x.m.delete(k) : x.m.set(k, v)); return x; };
let nth = 0; const INTO = new Map(), into = (c, o) => INTO.get(c)(o);
/** The federation: the e-cash it took, the sats it issued to this wallet's words, `reads` of its history. Its lock client: one write per row, "Success" with the new notes still to come. */
function world({ issueMs = 10 } = {}) {
  const W = { inOne: [], taken: new Set(), issued: 0, reads: 0, receives: 0, read: 'ok' }, TX = 'ab'.repeat(32), row = (op, state) => `02024221${op}`.slice(0, 4) + `42${op}${TX}${state}`, out = (op, state) => `0201fd027d${op}77${state}`;
  const client = (st) => { const rows = () => new Map(JSON.parse(st.entries())), sum = (p) => [...rows()].filter(([k]) => k.startsWith(p)).reduce((s, [, v]) => s + parseInt(v, 16), 0);
    const known = new Set([...rows().keys()]);   // as it read its store when it was opened
    const one = (f) => { const from = W.disk && W.disk.log.length; f(); if (W.disk) W.inOne.push([from, W.disk.log.length]); };
    const issue = (op) => setTimeout(() => one(() => { st.put(`a2${op}${out(op, '0300')}`, '00'); st.put(`aa${op.slice(0, 8)}`, M.toString(16)); st.remove(`a1${op}${out(op, '0000')}`); }), issueMs); for (const [k] of rows()) if (/^a1.*0000$/.test(k)) issue(k.slice(2, 66));
    return { balanceMsat: async () => String(sum('aa')), issuingMsat: async () => String([...rows()].filter(([k]) => /^a1.{64}0201.*0000$/.test(k)).length * M), issuingDetail: async () => { if (W.whileAsked) W.whileAsked(); return '[]'; }, gatewayFees: () => new Promise(() => {}),
      receiveEcash: async (e) => { W.receives++; const op = opOf(e); if (known.has(`2c${op}`)) return `{"state":"AlreadyReceived","msat":${M}}`; 
        known.add(`2c${op}`); if (W.taken.has(e)) { st.put(`2c${op}`, '01'); st.put(`a2${op}${row(op, '02054c6f73743a')}`, '00'); st.put(`a1${op}0200aa0000`.replace('0000', '9999'), '00'); return `{"state":"Rejected","msat":${M}}`; }
        W.taken.add(e); W.issued += M; one(() => { st.put(`2c${op}`, '01'); st.put(`a2${op}${row(op, '0000')}`, '00'); st.put(`a1${op}${out(op, '0000')}`, '00'); st.put(`a2${op}${row(op, '0100')}`, '00'); }); issue(op); await wait(1); return `{"state":"Success","msat":${M}}`; } }; };
  W.LC = { join: async (i, f, x, st) => { const r = new Map(JSON.parse(st.entries())); if (r.get('31') === '0003010100') return W.fill(st); if (!r.has('2f')) { st.put('2f', 'c0'); st.put('31', '01020000'); } return client(st); },
    recover: async (i, f, x, st) => { W.reads++; if (W.during) W.during(); if (W.read === 'refuse') throw new Error('no guardian answered'); st.put('2f', 'c0'); st.put('31', '0003010100'); if (W.read === 'half') return new Promise(() => {}); return W.fill(st); } };
  W.fill = (st) => { st.put('aaff', W.issued.toString(16)); st.put('31', '01020100'); return client(st); };
  W.open = async (d) => { const P = await import(`../src/page-lock.js?look-${++nth}`); P.setElsewhereSettleMs(2); const c = await P.openPlayerWallet({ federationId: fed, invite: INVITE, seed, LockClient: W.LC, storage: d, joinWaitMs: 2000 }); INTO.set(c, (o) => P.receivingWallet({ client: c, storage: d, seed, federationId: fed, ...o })); return c; };
  return W;
}
const kept = (d, e = NOTE, key = KEY) => E.moveEcashTransfer(d, key, E.moveEcashTransfer(d, key, null, 'intent', { fed: F, from: 'faucet welcome' }), 'kept', { ecash: e, msat: String(M) });
let clock = Date.now(); const later = () => (clock += E.ECASH_RECEIVE_CLAIM_MS + 1000), said = [];
const receive = (d, c, o = {}) => { const at = later(); return E.receiveKeptEcash({ storage: d, key: KEY, rec: E.readEcashTransfer(d, KEY), receive: (e) => c.receiveEcash(e), holds: async () => BigInt(await c.balanceMsat()) + BigInt(await c.issuingMsat()), into: into(c), onLook: (x) => said.push(x), nowMs: () => at, stepMs: 2, seenMs: 300, ...o }); };
/** The disk of the fault: the record claimed, nothing of the receive written; the federation took the notes. */
async function lost(o) { const W = world(o), d = disk(), c = await W.open(d); kept(d); const n = d.log.length; await receive(d, c); await wait(20); const x = after(d, n); said.length = 0; return { W, d: x }; }

test('#6915 the browser ended after any one of its writes: the sats are in the wallet afterwards, no record holds money, and the federation is read only when the wallet knows nothing of them', async () => {
  const W = world(), d = disk(), c = await W.open(d); kept(d); W.disk = d; const from = d.log.length, r = await receive(d, c); W.disk = null; assert.equal(r.state, 'Success'); assert.equal(await c.balanceMsat(), String(M), 'the notes were in before the record went'); assert.equal(d.getItem(KEY), null); assert.equal(W.reads, 0); let read = 0;
  for (let n = from; n <= d.log.length; n++) { if (W.inOne.some(([a, b]) => n > a && n < b)) continue; const x = after(d, n), was = W.reads; said.length = 0; const y = await W.open(x), s = E.readEcashTransfer(x, KEY) ? await receive(x, y) : { ok: true }; await wait(15); const rec = E.readEcashTransfer(x, KEY), at = `cut after write ${n - from}: ${s.state} ${s.why}`;
    assert.equal(s.ok, true, at); assert.ok(BigInt(await y.balanceMsat()) >= BigInt(M), at); assert.equal(E.ecashTransferMsatInFlight(rec), 0n, at); assert.ok(W.reads - was <= 1, at); assert.equal(said.length, W.reads - was, at); read += W.reads - was; }
  assert.ok(read >= 2, 'the cuts before the wallet wrote the receive down');
});
test('#6915 P1 other sats of the same size come in first after the restart: both sums are in the wallet', async () => {
  const { W, d } = await lost(), c = await W.open(d); assert.equal(JSON.parse(await c.receiveEcash(OTHER)).state, 'Success'); await wait(20); assert.equal(await c.balanceMsat(), String(M));
  const r = await receive(d, c); assert.deepEqual([r.looked, r.holdsMsat, W.reads, await c.balanceMsat()], [true, String(2 * M), 1, String(2 * M)]);
  const { W: V, d: e } = await lost(), a = await V.open(e); V.read = 'refuse'; const op = opOf(NOTE); { const st = L.walletStoreFor(e, fed, L.walletSecretFor(seed, fed)); st.entries(); st.put(`2c${op}`, '01'); st.put(`a2${op}020284${op}${'ab'.repeat(32)}02054c`, '00'); }   // refused by the page before, cut short before it wrote that down
  V.read = 'ok'; assert.equal(JSON.parse(await a.receiveEcash(OTHER)).state, 'Success'); await wait(20); const q = await receive(e, a); assert.deepEqual([q.looked, V.reads, await a.balanceMsat()], [true, 1, String(2 * M)], 'AlreadyReceived is no proof either');
});
test('#6915 P1b nothing is emptied while an invoice is open, a payment of the wallet is under way, or a call of it runs; asked for again it is read once that is over', async () => {
  const { W, d } = await lost(), c = await W.open(d), inv = `arena.deposit.pending.${F}.op1`, st = () => { const x = L.walletStoreFor(d, fed, L.walletSecretFor(seed, fed)); x.entries(); return x; };
  const no = async (why) => { said.length = 0; const r = await receive(d, c), rec = E.readEcashTransfer(d, KEY); assert.deepEqual([r.ok, r.retry, r.looking, r.waits, W.reads], [false, true, true, true, 0], r.why); assert.match(r.why, why); assert.match(said[0].waits, why); assert.deepEqual([rec.state, rec.look.begunAtMs, E.ecashTransferMsatInFlight(rec)], ['kept', undefined, 0n]); };
  d.setItem(inv, JSON.stringify([{ operation: 'op1', atMs: Date.now() }])); for (let i = 0; i < 4; i++) await no(/an invoice of it is still open/); d.removeItem(inv);
  st().put('a1ff01', '00'); await no(/a payment of it is still under way/); st().remove('a1ff01'); W.receives = 0;
  { const r = await receive(d, c, { into: into(c, { idle: () => false }) }); assert.deepEqual([r.waits, W.reads], [true, 0]); }
  W.whileAsked = () => { W.whileAsked = null; d.setItem(inv, JSON.stringify([{ operation: 'op1', atMs: Date.now() }])); }; await no(/not read back now: an invoice of it is still open/); d.removeItem(inv);   // opened during the last wait
  const r = await receive(d, c); assert.deepEqual([r.looked, W.reads, W.receives, await c.balanceMsat()], [true, 1, 0, String(M)], 'P1c: what did not begin cost nothing');
});
test('#6915 D1 D2 two records lost in one crash, and a receive refused on an earlier day: neither holds the other up, and one read-back answers for both', async () => {
  const K2 = KEY.replace('.1.welcome', '.2.merge'), W = world(), d = disk(), c = await W.open(d), one = (x, y, key) => receive(x, y, { key, rec: E.readEcashTransfer(x, key) }); kept(d); kept(d, OTHER, K2); const n = d.log.length; await one(d, c, KEY); await one(d, c, K2); await wait(20);
  const x = after(d, n), y = await W.open(x); W.taken.add('fedimint00001111'); assert.equal(JSON.parse(await y.receiveEcash('fedimint00001111')).state, 'Rejected'); const said1 = []; for (let i = 0; i < 2; i++) for (const k of [KEY, K2]) if (E.readEcashTransfer(x, k).state === 'kept') said1.push(await one(x, y, k));
  assert.match(said1[0].why, /still on the way/, 'the other record is money until it is refused too'); assert.deepEqual([W.reads, await y.balanceMsat(), ...[KEY, K2].map((k) => E.readEcashTransfer(x, k).state)], [1, String(2 * M), 'refused', 'refused']);
});
test('#6915 P2 paid out before the look, and a note truly spent by someone else: the words say what the wallet holds, nothing of spent or found; the record is kept as evidence and never read for again', async () => {
  const { W, d } = await lost(), c = await W.open(d); W.issued = 4000000; let during = null; W.during = () => { during = E.readEcashTransfer(d, KEY); }; const r = await receive(d, c); assert.deepEqual([r.ok, r.looked, r.holdsMsat], [true, true, '4000000']); assert.ok(!r.why);
  assert.ok(during.look.begunAtMs && during.receivingAtMs, 'written before the store is emptied, and claimed'); const rec = E.readEcashTransfer(d, KEY); assert.deepEqual([rec.state, rec.ecash], ['refused', NOTE]);
});
test('#6915 the record stays while the notes are still being issued; a slow wallet, and one another tab received into, are not read back', async () => {
  const W = world({ issueMs: 120 }), d = disk(), c = await W.open(d); kept(d); const a = await receive(d, c, { seenMs: 10 }); assert.deepEqual([a.ok, a.waiting, W.reads], [true, true, 0]); assert.ok(E.readEcashTransfer(d, KEY).receivingAtMs, 'claimed: its sats are not counted twice');
  const b = await receive(d, c, { seenMs: 10 }); assert.deepEqual([b.state, b.waiting], ['AlreadyReceived', true]); await wait(130); const e = await receive(d, c); assert.deepEqual([e.ok, W.reads, d.getItem(KEY)], [true, 0, null]);
  const V = world(), x = disk(), one = await V.open(x), two = await V.open(x); E.moveEcashTransfer(x, KEY, kept(x), 'kept', { receivingAtMs: 1, receivingHeldMsat: '0' }); await one.receiveEcash(NOTE); await wait(20); const r = await receive(x, two); assert.deepEqual([r.ok, r.state, V.reads, x.getItem(KEY), await two.balanceMsat()], [true, 'AlreadyReceived', 0, null, String(M)]);
});
test('#6915 a read-back broken off is ended by the next open, and not begun a second time', async () => {
  for (const how of ['half', 'refuse']) { const { W, d } = await lost(), c = await W.open(d); W.read = how; const p = receive(d, c); if (how === 'half') { p.catch(() => {}); await wait(30); } else { const r = await p; assert.deepEqual([r.looking, r.waits], [true, false]); }
    const x = after(d, d.log.length); for (const [k, v] of d.m) x.m.set(k, v); assert.ok(E.readEcashTransfer(x, KEY).look.begunAtMs, how); W.read = 'ok'; const was = W.reads, y = await W.open(x), r = await receive(x, y); assert.deepEqual([r.looked, await y.balanceMsat()], [true, String(M)], how); assert.equal(W.reads - was, how === 'half' ? 0 : 1, how); }
});
test('#6915 the page: a welcome kept from a page cut short is not said to be credited; what is looked for, why it waits and what the wallet holds is said, and no second welcome is asked for', async () => {
  const HTML = readFileSync(new URL('../../../src/arena-ui/index.html', import.meta.url), 'utf8'), from = HTML.indexOf('    // SATS THAT CAME IN AND ARE NOT IN THE WALLET (kanban #6915'), to = HTML.indexOf('    async function welcomeSats() {'); assert.ok(from > 0 && to > from);
  const { W, d } = await lost(), c = await W.open(d), words = [], window = { ARENA_MONEY_ALERT: { coming: (x) => words.push(x) } }; let asks = 0; { const rec = E.readEcashTransfer(d, KEY); E.moveEcashTransfer(d, KEY, rec, 'kept', { receivingAtMs: 1, receivingHeldMsat: '0' }); }
  const keys = new Proxy(d, { ownKeys: () => [...d.m.keys()], getOwnPropertyDescriptor: (t, k) => ({ value: d.getItem(k), enumerable: true, configurable: true }), get: (t, k) => t[k] });
  const C = { ...E, receivingWallet: (o) => into(c, { ...o, client: c, storage: d }), toHex: hex, FAUCET_GRANTS: { welcome: { invoiceMsat: M } }, faucetEcashRowOnce: () => assert.fail('a row for sats nobody saw'), askFaucet: async () => { asks++; return { ecash: 'second' }; } };
  const welcome = new Function('window', 'ARENACLIENT', 'vault', `${HTML.slice(from, to)}\nreturn welcomeEcash;`)(window, C, () => keys), go = () => welcome({ seed, open: async () => c, federationId: fed, onKept: () => words.push('credited') });
  d.setItem(`arena.deposit.pending.${F}.op1`, JSON.stringify([{ operation: 'op1', atMs: Date.now() }])); await go(); assert.deepEqual(words, ['3,000 sats that came in earlier may be missing from your wallet. It will be read again from the federation to look for them; that waits because an invoice of it is still open.']);
  d.removeItem(`arena.deposit.pending.${F}.op1`); words.length = 0; const r = await go(); assert.equal(r.looked, true); assert.match(words[0], /^3,000 sats .* It is being read again .*keep this page open\.$/); assert.deepEqual(words.slice(1), ['Your wallet was read again from the federation. It holds 3,000 sats: everything the federation has for it.']); assert.equal(asks, 0);
});
