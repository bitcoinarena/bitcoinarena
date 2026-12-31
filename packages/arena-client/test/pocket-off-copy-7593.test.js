// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #7593: SIGNED IN AT THIS NODE BEFORE, PLAYED WITH THE POCKET, SIGNED IN AGAIN WITHOUT IT - the balance is right at once. The registrar, the page's mark and the wallet's open are the real
// ones; the federation is a stand-in: 1.64 million items of others, then this seed's, every note paid once. Its lock client reads as Fedimint's mintv2 does and leaves the state of a finished read in
// the store, so a wallet read back here holds a point of its own. BY ITSELF NO PAGE READS THE WHOLE HISTORY (some 200 MB): from that point only, about 117 bytes an item. The lock client's rows have the shapes the shipped one writes (heal-joined-empty-6824.test.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { createHash } from 'node:crypto';
import { LOGIN, searchOf, FROM_LOGIN, BROWSER } from './from-login-page.js';
import { walletStoreFor, walletSecretFor, setElsewhereSettleMs } from '../src/page-lock.js';
import { checkpointRow } from '../src/restore-point.js';
import { startPocketLobby } from '../src/pocket-lobby.js';

setElsewhereSettleMs(5);
const hex = (b) => Buffer.from(b).toString('hex'), fromHex = (h) => new Uint8Array(h.match(/../g).map((x) => parseInt(x, 16))), wait = (ms) => new Promise((ok) => setTimeout(ok, ms));
const realNow = Date.now.bind(Date); let shift = 0; Date.now = () => realNow() + shift;
const fed = new Uint8Array(32).fill(0x75), SEED = '93'.repeat(32), seed = fromHex(SEED), secret = walletSecretFor(seed, fed), INVITE = 'fed11qgqpw9thwvaz7te3xgmjuvpwxqhrzw' + 'q'.repeat(20);
const RECOVER_PENDING = '0003010100', RECOVERED = '01020100', FRESH = '01020000';
const read = (f) => readFileSync(new URL(`../../../src/arena-ui/${f}`, import.meta.url), 'utf8'), html = read('index.html');
const RS = /<script>([\s\S]*?)<\/script>/.exec(read('verify-sw.html'))[1], pageSrc = html.slice(html.indexOf('    function vault() {'), html.indexOf('    // AT LOAD (kanban #2274)'));
const store = (m = new Map()) => ({ m, get length() { return m.size; }, key: (i) => [...m.keys()][i] ?? null, getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => { m.set(k, String(v)); }, removeItem: (k) => { m.delete(k); } });

const BASE = 1_640_000, ITEM_BYTES = 117;   // 1,626,251 items were 163 slices of about 1.1 MB (kanban #6019)
const big = (n) => (n < 0xfd ? n.toString(16).padStart(2, '0') : n <= 0xffff ? 'fd' + n.toString(16).padStart(4, '0') : 'fe' + n.toString(16).padStart(8, '0')), hashOf = (note) => createHash('sha256').update(note).digest('hex').slice(0, 40);
const stateRow = (next, total, open) => { const k = open.map((x) => [hashOf(x), x]).sort(); return big(next) + big(total) + big(k.length) + k.map(([h, x]) => h + x + 'ab'.repeat(64)).join('') + big(k.length) + k.map(([h]) => h).join(''); };
/** A note: 17 bytes, its denomination (2^d msat) and its tweak. `reads` the reads of the whole history, `fromPoint` those from a point, `items` what they read. */
function federation() {
  const F = { log: [], spent: new Set(), n: 0, reads: 0, fromPoint: 0, items: 0, joins: 0, others: 0, recover: 'ok' };
  const rowsOf = (st) => new Map(JSON.parse(st.entries())), notesOf = (st) => [...rowsOf(st).keys()].filter((k) => k.startsWith('aa')).map((k) => k.slice(2)), worth = (x) => 2 ** parseInt(x.slice(0, 2), 16);
  const total = () => BASE + F.others + F.log.length, make = (msat) => { const out = []; for (let d = 0, m = BigInt(msat); m > 0n; d++, m >>= 1n) if (m & 1n) { const x = d.toString(16).padStart(2, '0') + (++F.n).toString(16).padStart(32, '0'); F.log.push({ at: total(), out: x }); out.push(x); } return out; };
  const issue = (st, msat) => { for (const x of make(msat)) st.put('aa' + x, '01'); }, spend = (x) => { F.log.push({ at: total(), in: x }); F.spent.add(x); };
  const client = (st) => ({ balanceMsat: async () => String(notesOf(st).reduce((n, x) => n + worth(x), 0)), issuingDetail: async () => '[]', issuingMsat: async () => '0',
    receive: async (msat) => { issue(st, msat); return '{}'; },
    sendEcash: async (msat) => { let left = Number(msat); const use = []; for (const x of notesOf(st)) { if (left <= 0) break; use.push(x); left -= worth(x); } if (left > 0) throw new Error('insufficient funds'); if (use.some((x) => F.spent.has(x))) throw new Error('already spent'); for (const x of use) { spend(x); st.remove('aa' + x); } if (left < 0) issue(st, -left); return '{}'; } });
  const fill = (st, next, end, open) => { const held = new Set(open); F.items += end - next; for (const x of F.log) if (x.at >= next && x.at < end) { if (x.out) held.add(x.out); else held.delete(x.in); } st.put('ff0221', stateRow(end, end, [...held])); for (const x of held) st.put('aa' + x, '01'); st.put('31', RECOVERED); return client(st); };
  const begin = (st, next, open) => { assert.equal(notesOf(st).length, 0, 'read into an empty store'); if (F.recover === 'refuse') throw new Error('no guardian answered'); const end = total(); st.put('2f', 'c0'); st.put('ff0221', stateRow(next, end, open)); st.put('31', RECOVER_PENDING); if (F.recover === 'half') return new Promise(() => {}); return fill(st, next, end, open); };
  F.LC = { join: async (i, f, x, st) => { F.joins++; const m = rowsOf(st); if (m.get('31') === RECOVER_PENDING) { const c = checkpointRow('ff0221', m.get('ff0221')); return fill(st, c.n, c.total, c.open); } if (!m.has('2f')) { F.empty = true; st.put('2f', 'c0'); st.put('31', FRESH); } return client(st); },
    recover: async (i, f, x, st) => { F.reads++; return begin(st, 0, []); },
    recoverFromPoint: async (i, f, x, st, from, open) => { if (from >= total()) { F.reads++; return begin(st, 0, []); } F.fromPoint++; return begin(st, from, open.match(/.{34}/g) || []); } };
  F.give = (msat) => make(msat); F.sats = () => F.log.filter((x) => x.out && !F.spent.has(x.out)).reduce((n, x) => n + worth(x.out), 0) / 1000; F.quiet = () => { F.reads = F.fromPoint = F.items = 0; }; return F;
}
let pages = 0;
/** One browser at one node: what it keeps, and the wallet frame's own storage. A new page is a new copy of the modules. */
function browser(F, local = store()) {
  const B = { local, session: store(), frame: store() }, wallet = (P, st) => P.openPlayerWallet({ federationId: fed, invite: INVITE, seed, LockClient: F.LC, storage: st, joinWaitMs: 300 });
  B.handOver = async (extra) => {
    const el = { textContent: '', className: '', style: {}, appendChild: () => {} }, reg = { update: async () => {}, active: { postMessage: (m, [port]) => setTimeout(() => port.postMessage({ t: 'arena-sw-ready', files: 1, release: 'r', selfHash: m.selfHash }), 0) } };
    class MC { constructor() { this.port1 = {}; this.port2 = { postMessage: (d) => this.port1.onmessage && this.port1.onmessage({ data: d }) }; } }
    const hash = '#arena-handover=' + encodeURIComponent(JSON.stringify({ list: 'arena-page-hashes/1\n', release: 'r', bundle: 'b', selfHash: 'ab'.repeat(32), nodes: [], back: `${LOGIN}/login.html?net=testnet`, ...extra })), win = {}; win.parent = win;
    let moved; const done = new Promise((ok) => { moved = ok; });
    vm.runInNewContext(RS, { ...BROWSER, window: win, document: { ...FROM_LOGIN, getElementById: () => el, createElement: () => ({ style: {} }) }, MessageChannel: MC, JSON, setTimeout, navigator: { serviceWorker: { register: async () => reg, ready: Promise.resolve(reg) } }, caches: { delete: async () => true },
      location: { hash, search: searchOf(hash), pathname: '/site/verify-sw.html', replace: moved, assign: () => {} }, history: { replaceState: () => {} }, sessionStorage: B.session, localStorage: B.local, crypto: globalThis.crypto, decodeURIComponent, Array, String, URL });
    await done;
  };
  /** the lobby's page load: the mark of the sign-in, then the wallet's open */
  B.load = async () => { const P = await import(`../src/page-lock.js?page-7593-${++pages}`); P.setElsewhereSettleMs(5); const window = { localStorage: B.local, sessionStorage: B.session };
    vm.runInNewContext(pageSrc, { window, sessionStorage: B.session, ARENACLIENT: P }); window.ARENA_MARK_SIGNED_IN(); if (B.points) P.useRestorePoints(B.points); B.P = P; return P; };
  B.signIn = async () => { await B.handOver({ seed: SEED }); return wallet(await B.load(), B.local); };
  B.reload = async () => wallet(await B.load(), B.local);
  /** the pocket: the hand-over with no seed, its lobby, and the frame's own copy of the main wallet */
  B.pocket = async () => { await B.handOver({ pocket: 1, wallet: `${LOGIN}/wallet.html`, login: `${LOGIN}/login.html` }); const P = await import(`../src/page-lock.js?frame-7593-${++pages}`); P.markSeedRecover(B.frame, SEED); return wallet(P, B.frame); };
  B.lobby = (w) => startPocketLobby({ win: {}, doc: {}, session: B.session, local: B.local, everyMs: 1e6, mount: () => ({ state: { paired: true }, ready: Promise.resolve(), client: { hello: async () => ({ ok: true, player: '11'.repeat(32) }), balance: async () => ({ ok: true, mainMsat: await w.balanceMsat() }) } }) });
  B.row = (k, v) => { const x = walletStoreFor(B.local, fed, secret); x.entries(); if (v === null) x.remove(k); else x.put(k, v); };
  B.keys = (re) => [...B.local.m.keys()].filter((k) => re.test(k)); return B;
}
/** Signed in with 3,000 sat, then the pocket: a stake of 1,000 out, a win of 700 in. 2,700 are right, 3,000 the old copy says. */
async function played({ legacy = false } = {}) {
  const F = federation(); F.give(1_000_000); F.give(2_000_000); const B = browser(F), w = await B.signIn(); assert.equal(await w.balanceMsat(), '3000000');
  const main = await B.pocket(), P = legacy ? null : B.lobby(main); F.others += 11_000; await main.sendEcash('1000000'); await main.receive('700000'); if (P) P.stop(); F.quiet(); return { F, B, main };
}

test('#7593 signed in, played with the pocket, signed in again without it: the balance is right at once, read back once and not at every sign-in', async () => {
  for (const legacy of [true, false]) {   // true: a pocket of a page from before this change left only the frame's address here
    const { F, B } = await played({ legacy }), w = await B.signIn(); assert.equal(await w.balanceMsat(), '2700000', `legacy ${legacy}`); assert.equal(F.sats(), 2700); assert.deepEqual([F.reads, F.fromPoint], [0, 1]);
    assert.ok(F.items > 11_000 && F.items * ITEM_BYTES < 1.5e6, `a day of the federation: ${F.items} items, about ${(F.items * ITEM_BYTES / 1e6).toFixed(1)} MB; the whole history is ${((BASE + F.others) * ITEM_BYTES / 1e6).toFixed(0)} MB`); console.log(`read ${F.items} items, about ${(F.items * ITEM_BYTES / 1e6).toFixed(2)} MB, of ${BASE + F.others + F.log.length}`);
    assert.notEqual(B.local.getItem('arena.wallet.frame'), null, 'an open pocket tab needs it'); assert.equal(B.keys(/^arena\.walletstale\..*\.pocket$/).length, 1, 'the old copy is kept beside it');
    for (const again of [B.reload, B.signIn, B.signIn]) assert.equal(await (await again()).balanceMsat(), '2700000'); assert.deepEqual([F.reads, F.fromPoint], [0, 1], 'once');
    await w.sendEcash('2700000'); assert.equal(F.sats(), 0); await assert.rejects(w.sendEcash('1000'), /insufficient/); assert.ok(!F.empty);
  }
});
test('#7593 #7595 with the restore points the page without a pocket learns for the next place (learnOnly): still read from its own point, never the whole history, and that read is told to nobody as a full one', async () => {
  assert.match(html, /if \(!window\.ARENA_POCKET [^\n]*useRestorePoints\(\{[^\n]*learnOnly: true \}\)/);
  const { F, B } = await played(), told = []; B.points = { load: async () => ({ point: null }), save: async (p) => { told.push(p); return true; }, learnOnly: true };
  assert.equal(await (await B.signIn()).balanceMsat(), '2700000'); await wait(20); assert.deepEqual([F.reads, F.fromPoint], [0, 1]); assert.deepEqual(told, []);
  assert.equal(await (await B.reload()).balanceMsat(), '2700000'); assert.deepEqual([F.reads, F.fromPoint], [0, 1], 'once');
  // broken off and gone on with on the next page
  const X = await played(); X.B.points = B.points; X.F.recover = 'half'; await assert.rejects(X.B.signIn(), /did not open/); X.F.recover = 'ok'; assert.equal(await (await X.B.reload()).balanceMsat(), '2700000'); assert.deepEqual([X.F.reads, X.F.fromPoint], [0, 1]); await wait(20); assert.deepEqual(told, []);
});
test('#7593 the pocket again after that: read again, once; a browser that never had a pocket: never', async () => {
  const { F, B, main } = await played(); await B.signIn(); shift += 5000; const m2 = await B.pocket(), P = B.lobby(m2); await wait(5); await P.read(); await main.receive('300000'); P.stop(); await B.signIn(); await B.signIn(); assert.deepEqual([F.reads, F.fromPoint], [0, 2]);
  assert.equal(await (await B.signIn()).balanceMsat(), '3000000');
  const G = federation(); G.give(5000); const C = browser(G); await C.signIn(); await C.signIn(); await C.reload(); assert.deepEqual([G.reads, G.fromPoint], [1, 0]);
});
test('#7593 a wallet of another phrase, opened for a moment to move its sats, is not read back for minutes; at its own sign-in it is', async () => {
  const { F, B } = await played(), P = await B.load(); let own = '55'.repeat(32); P.useOwnPhrase(() => own); const open = () => P.openPlayerWallet({ federationId: fed, invite: INVITE, seed, LockClient: F.LC, storage: B.local, joinWaitMs: 300 });
  await open(); assert.equal(F.reads, 0); P.forgetPhraseWallets(SEED); own = SEED; assert.equal(await (await open()).balanceMsat(), '2700000'); assert.deepEqual([F.reads, F.fromPoint], [0, 1]);
  assert.match(html, /useOwnPhrase\(\(\) => sessionStorage\.getItem\('arena\.player\.seed'\)/);
});
test('#7593 the main balance changes in a pocket tab left open after the sign-in: the next open reads again, and nothing is read for a balance that stands still', async () => {
  const { F, B, main } = await played(), P = await (async () => { const x = B.lobby(main); await x.read(); return x; })(); await B.signIn(); assert.equal(F.fromPoint, 1); shift += 1000; await P.read(); await B.reload(); assert.equal(F.fromPoint, 1);
  await main.receive('50000'); await P.read(); assert.equal(await (await B.reload()).balanceMsat(), '2750000'); assert.deepEqual([F.reads, F.fromPoint], [0, 2]); P.stop();
});
test('#7593 not while a payment, a deposit, e-cash or an unanswered lock of it is on its way: opened as kept, said why, and read at the next chance - the next open, or the quiet lobby', async () => {
  const f = hex(fed), put = (k, v) => [(B) => B.local.setItem(k, JSON.stringify(v)), (B) => B.local.removeItem(k)];
  for (const [what, [on, off], why] of [['a payment out', [(B) => B.row('a1ff01', '00'), (B) => B.row('a1ff01', null)], /a payment of it is still under way/],
    ['a deposit', put(`arena.deposit.pending.${f}.op1`, [{ operation: 'op1', atMs: Date.now() }]), /an invoice of it is still open/],
    ['e-cash out', put('arena.ecash.pending.1', { v: 3, state: 'kept', fed: f }), /still on the way to another wallet/],
    ['a lock with no answer', put(`arena.lock.intent.${'ab'.repeat(32)}.${'cd'.repeat(8)}`, { v: 3, state: 'intent', atMs: Date.now(), txid: null }), /a stake of it is still being locked/]]) {
    for (const quiet of [false, true]) {
      const { F, B } = await played(); on(B); let w = await B.signIn(); assert.equal(await w.balanceMsat(), '3000000', what); assert.equal(F.fromPoint, 0, what); assert.equal(B.P.walletRestoring(B.local, seed, fed), null, 'play is not stopped by a read that waits');
      const o = { storage: B.local, seed, federationId: fed }; assert.match(B.P.healNote(B.local, seed, fed), why); assert.match(B.P.healNote(B.local, seed, fed), /your balance may change/); assert.equal(await B.P.healWallet(w, o), false); off(B);
      if (quiet) assert.equal(await B.P.healWallet(w, o), true, what); else w = await B.reload(); assert.equal(await w.balanceMsat(), '2700000', what); assert.equal(B.P.healNote(B.local, seed, fed), null); await B.signIn(); assert.deepEqual([F.reads, F.fromPoint], [0, 1]);
    }
  }
});
test('#7593 the tab closes anywhere in the reading: the next page goes on with it or begins again, never with half a wallet; only between the mark and the first row is the old copy opened once more', async () => {
  const probe = await played(); let writes = 0; for (const n of ['setItem', 'removeItem']) { const was = probe.B.local[n]; probe.B.local[n] = (...a) => { writes++; was(...a); }; } await probe.B.signIn(); assert.ok(writes > 10);
  let old = 0;
  for (let cut = 1; cut <= writes; cut++) {
    const { F, B } = await played(); let n = 0, kept = null; for (const name of ['setItem', 'removeItem']) { const was = B.local[name]; B.local[name] = (...a) => { was(...a); if (++n === cut) kept = new Map(B.local.m); }; }
    await B.signIn(); if (!kept) continue; const C = browser(F, store(kept)); let v = await (await C.signIn()).balanceMsat(); if (v === '3000000') { old++; v = await (await C.reload()).balanceMsat(); } assert.equal(v, '2700000', `closed after write ${cut} of ${writes}`); assert.ok(!F.empty, `write ${cut}`); assert.equal(F.reads, 0, `no whole read after write ${cut}`);
  }
  assert.ok(old <= 1, `${old} cuts opened the old copy`);
});
test('#7593 while it reads, the page has words and no number; a federation that does not answer leaves it owed; a full browser keeps the copy as it is', async () => {
  const { F, B } = await played(); await B.handOver({ seed: SEED }); let P = await B.load(); B.local.setItem(`arena.ledger.${hex(fed)}`, '[]'); assert.notEqual(P.walletRestoring(B.local, seed, fed), null, 'before it began'); F.recover = 'half';
  const open = () => P.openPlayerWallet({ federationId: fed, invite: INVITE, seed, LockClient: F.LC, storage: B.local, joinWaitMs: 60 }); await assert.rejects(open(), /did not open/); assert.match(P.restoringWords(P.walletRestoring(B.local, seed, fed)), /does not answer at the moment, so your wallet is not restored yet\. Your sats are safe/);
  F.recover = 'ok'; assert.equal(await (await B.reload()).balanceMsat(), '2700000'); assert.deepEqual([F.reads, F.fromPoint], [0, 1], 'gone on with');
  const X = await played(); X.F.recover = 'refuse'; await assert.rejects(X.B.signIn(), /no guardian answered/); X.F.recover = 'ok'; assert.equal(await (await X.B.signIn()).balanceMsat(), '2700000'); assert.ok(!X.F.empty); assert.equal(X.F.reads, 0, 'begun again from the same point');
  const Y = await played(), set = Y.B.local.setItem; Y.B.local.setItem = (k, v) => { if (/^arena\.walletstale\./.test(k)) throw new Error('QuotaExceededError'); set(k, v); }; assert.equal(await (await Y.B.signIn()).balanceMsat(), '3000000'); assert.equal(Y.B.keys(/^arena\.wallet\.recovering\./).length, 0);
  Y.B.local.setItem = set; assert.equal(await (await Y.B.signIn()).balanceMsat(), '2700000');
});
test('#7593 200 random pockets, notes of the old copy spent or kept: read on from its own point the wallet is what the federation says', async () => {
  let x = 7; const rnd = (n) => { x = (x * 1103515245 + 12345) % 2147483648; return x % n; };
  for (let n = 0; n < 200; n++) {
    const { F, B, main } = await played(); for (let i = rnd(6); i > 0; i--) { F.others += rnd(3000); if (rnd(2)) await main.receive(String(1 + rnd(900000))); else await main.sendEcash(String(1 + rnd(Number(await main.balanceMsat()) - 1))); }
    F.quiet(); const w = await B.signIn(); assert.equal(Number(await w.balanceMsat()), Math.round(F.sats() * 1000), `pocket ${n}`); assert.deepEqual([F.reads, F.fromPoint], [0, 1]);
  }
});
test('#7593 a wallet made new here has no point of its own: nothing is read by itself, the page says so and offers the whole read, and the player\'s tap makes it right - not while a payment runs', async () => {
  const F = federation(), B = browser(F); await B.handOver({ seed: SEED, welcome: true }); let w = await B.reload(); await w.receive('3000000'); const main = await B.pocket(), L = B.lobby(main); await main.sendEcash('1000000'); await main.receive('700000'); L.stop(); F.quiet();
  w = await B.signIn(); const o = { storage: B.local, seed, federationId: fed }, state = () => B.P.pocketReadState(B.local, seed, fed); assert.equal(await w.balanceMsat(), '3000000'); assert.deepEqual([F.reads, F.fromPoint], [0, 0]); assert.equal(state(), 'due'); assert.equal(await B.P.healWallet(w, o), false); assert.equal(B.P.walletRestoring(B.local, seed, fed), null);
  B.row('a1ff01', '00'); await assert.rejects(B.P.readWholeWallet(w, o), (e) => e.waits === 'a payment of it is still under way'); assert.equal(F.reads, 0); B.row('a1ff01', null);
  await B.P.readWholeWallet(w, o); assert.equal(await w.balanceMsat(), '2700000'); assert.deepEqual([F.reads, F.fromPoint], [1, 0]); assert.equal(state(), null); await B.signIn(); assert.equal(F.reads, 1); assert.equal(state(), null);
  const P = await played(), v = await P.B.signIn(); assert.equal(P.B.P.pocketReadState(P.B.local, seed, fed), 'read', 'the way out stays'); await P.B.P.readWholeWallet(v, { ...o, storage: P.B.local }); assert.equal(await v.balanceMsat(), '2700000'); assert.equal(P.F.reads, 1); assert.equal(P.B.P.pocketReadState(P.B.local, seed, fed), null);
});
test('#7593 the button: only after a pocket, with its size, once per tap, and why not when it may not', async () => {
  const a = html.indexOf('    let readingWhole = false;'), code = html.slice(a, html.indexOf('    // A WALLET OF THIS TAB JOINED EMPTY AFTER', a)); assert.ok(a > 0); let b = null, state = 'due', play = null, asked = 0, go = null, sums = 0;
  const line = { after: (x) => { b = x; } }, document = { getElementById: (id) => (id === 'arena-balance-line' ? line : b), createElement: () => ({ dataset: {}, remove() { b = null; } }) }, window = { ARENA_POCKET: null, ARENA_WALLETS: new Map([['aa', 'client']]), ARENA_BROWSER_STORE: () => 'store', ARENA_SUM_BALANCES: async () => { sums++; } };
  new Function('window', 'document', 'ARENACLIENT', 'walletSeed', 'console', code)(window, document, { fromHex: (h) => h, toHex: (h) => h, pocketReadState: () => state, readFromPoint: () => play, readWholeWallet: (c, o) => { asked++; assert.deepEqual([c, o.federationId], ['client', 'aa']); return new Promise((ok, no) => { go = { ok, no }; }); } }, () => 'seed', { log: () => {} });
  const paint = window.ARENA_PAINT_READ_WHOLE; paint(false); assert.equal(b, null); paint(true); assert.match(b.textContent, /may be out of date.*about 200 MB, some minutes/); const done = b.onclick(); b.onclick(); assert.equal(asked, 1); assert.match(b.textContent, /keep this page open/); paint(true); assert.match(b.textContent, /keep this page open/);
  go.no(Object.assign(new Error('x'), { waits: 'an invoice of it is still open' })); await done; assert.equal(b.textContent, 'Not done: an invoice of it is still open'); assert.equal(sums, 1); state = 'read'; shift += 20000; paint(true); assert.match(b.textContent, /^Balance wrong\? Read everything again \(about 200 MB/); state = null; paint(true); assert.equal(b, null);
  state = 'due'; window.ARENA_POCKET = {}; paint(true); assert.equal(b, null, 'with a pocket the frame has its own'); play = 'read'; paint(true); assert.match(b.textContent, /^Balance wrong\? Read everything again/, 'but a play wallet read from its kept point (kanban #8375) has it');
  const said = []; window.ARENA_STAGE_POCKET = async (hex) => (born) => said.push([hex, born, asked]); const read = b.onclick(); await null; await null; assert.deepEqual(said, [['seed', { ask: 'born', federation: 'aa', n: 0 }, 2]], 'the login page is told to void the point as the read begins, not after it'); go.ok(); await read;
});
test('#7593 the header: neither the number of the last visit nor 0 while the wallet is read back', () => {
  const a = html.indexOf('    window.ARENA_RESTORING_SHORT = '), code = html.slice(a, html.indexOf('    // BESIDE THE NUMBER, WHAT IT LACKS', a));
  const say = (win, { now = null, owed = false } = {}) => { const window = { ...win }; new Function('window', 'ARENACLIENT', 'sessionStorage', 'vault', code)(window, { recoveryNow: () => now, readBackOwed: () => owed, fromHex }, { getItem: () => SEED }, () => ({})); return window.ARENA_OPENING_SHORT(); };
  const last = { sats: 3000, last: 1 }, now = { federation: 'aa', percent: 40 };
  assert.equal(say({ ARENA_WALLET_BALANCE: last }, { owed: true }), 'Restoring …'); assert.equal(say({ ARENA_WALLET_BALANCE: last }, { now }), 'Restoring 40 %'); assert.equal(say({ ARENA_WALLET_BALANCE: { sats: 0 } }, { now }), 'Restoring 40 %');
  assert.equal(say({ ARENA_WALLET_BALANCE: last }), ''); assert.equal(say({ ARENA_WALLET_BALANCE: { sats: 0 } }), ''); assert.equal(say({ ARENA_WALLET_BALANCE: { sats: 500 } }, { now }), '', 'another federation\'s sats stay said'); assert.equal(say({}, { now }), '');
  assert.equal(say({ ARENA_WALLET_BALANCE: { sats: 2700 }, ARENA_WALLETS: new Map([['aa', {}]]) }, { now }), '');
});

// kanban #7595: A NOTE SPENT ELSEWHERE is read from the wallet's own point where the relay's points may not be used (the lobby that holds the phrase only learns them, and a page without them):
// without it the refused payment read the whole history, minutes for nothing.
const LEARN_ONLY = () => ({ load: async () => ({ point: null }), save: async () => true, learnOnly: true });
const right = (F) => String(Math.round(F.sats() * 1000));

test('#7595-1 a wallet read back once, its notes spent at another copy, a payment refused as spent: read on from its own point, never the whole history, and the balance is right', async () => {
  for (const [what, points] of [['the lobby, points only learned', LEARN_ONLY()], ['no restore points', undefined]]) {
    const { F, B, main } = await played(); B.points = points;
    const w = await B.signIn(); assert.equal(await w.balanceMsat(), '2700000', what);
    F.others += 5000; await main.sendEcash('2700000'); await main.receive('300000'); F.quiet();
    await w.sendEcash('100000');
    assert.deepEqual([F.reads, F.fromPoint], [0, 1], what); assert.equal(await w.balanceMsat(), right(F), what); assert.equal(right(F), '200000', what);
  }
});

test('#7595-2 a wallet made new here has no point of its own, and the wallet frame keeps the points it may use: spent elsewhere there, the whole read as before', async () => {
  const F = federation(), B = browser(F); B.points = LEARN_ONLY(); await B.handOver({ seed: SEED, welcome: true });
  const w = await B.reload(); await w.receive('3000000');
  const other = await browser(F).pocket(); await other.sendEcash('3000000'); await other.receive('300000'); F.quiet();
  await w.sendEcash('100000');
  assert.deepEqual([F.reads, F.fromPoint], [1, 0]); assert.equal(await w.balanceMsat(), right(F)); assert.equal(right(F), '200000');
  // the relay's points allowed (no learnOnly): what plan() names is read, here none - the store's own point is not taken in its place
  const P = await played(); const all = LEARN_ONLY(); delete all.learnOnly; P.B.points = all;
  const v = await P.B.signIn(); assert.equal(await v.balanceMsat(), '2700000'); await P.main.sendEcash('2700000'); await P.main.receive('300000'); P.F.quiet();
  await v.sendEcash('100000');
  assert.deepEqual([P.F.reads, P.F.fromPoint], [1, 0]); assert.equal(await v.balanceMsat(), right(P.F));
});

// kanban #7595: IN A NEARLY FULL BROWSER the point (about 2.7 KB) finds room as the copy does, and a point that finds none never ends the read: the whole read, as before.
/** Spent elsewhere with `left` characters free; `free(local)` is what the page can give up when it is asked for room. */
async function nearlyFull(left, free = () => {}, before = () => {}) {
  const { F, B, main } = await played(); B.points = LEARN_ONLY();
  const w = await B.signIn(); assert.equal(await w.balanceMsat(), '2700000'); await main.sendEcash('2700000'); await main.receive('300000'); F.quiet(); before(B);
  const size = () => [...B.local.m].reduce((n, [k, v]) => n + k.length + v.length, 0); B.local.m.set('old', 'x'.repeat(200000));
  const cap = size() + left, set = B.local.setItem, X = { F, B, w, asked: 0 };
  B.local.setItem = (k, v) => { const had = B.local.m.get(k); if (size() - (had === undefined ? 0 : k.length + had.length) + k.length + String(v).length > cap) throw Object.assign(new Error('exceeded the quota'), { name: 'QuotaExceededError' }); set(k, v); };
  B.P.onStorageFull(() => { X.asked++; free(B.local); });
  return X;
}

test('#7595-3 a nearly full browser, a payment refused as spent elsewhere: the page makes room for the point, and the read goes on from it', async () => {
  const X = await nearlyFull(1000, (local) => local.m.delete('old'));
  await X.w.sendEcash('100000');
  assert.ok(X.asked > 0); assert.deepEqual([X.F.reads, X.F.fromPoint], [0, 1]); assert.equal(await X.w.balanceMsat(), right(X.F)); assert.equal(right(X.F), '200000');
});

test('#7595-4 no room for the point even after the page made what it could: the wallet heals with the whole read, the copy kept', async () => {
  // an older, larger copy of this wallet is replaced by the new one: the copy fits, the point never does
  let copy;
  const X = await nearlyFull(1000, undefined, (B) => { copy = B.keys(/^arena\.walletstale\..*\.pocket$/)[0].slice(0, -'.pocket'.length); B.local.m.set(copy, JSON.stringify({ atMs: 1, rows: [], was: 'x'.repeat(20000) })); });
  await X.w.sendEcash('100000');
  assert.ok(X.asked > 0); assert.deepEqual([X.F.reads, X.F.fromPoint], [1, 0]); assert.equal(await X.w.balanceMsat(), right(X.F)); assert.equal(right(X.F), '200000');
  assert.ok(JSON.parse(X.B.local.getItem(copy)).rows.length > 0, 'the copy kept is this one'); assert.deepEqual(X.B.keys(/pocketpoint/), []);
});
