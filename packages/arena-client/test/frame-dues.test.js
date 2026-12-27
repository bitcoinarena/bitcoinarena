// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// WHAT A POCKET ROUND PAYS IS COLLECTED BY THE WALLET FRAME ITSELF: the stake made, the lobby's tab closed, the lobby opened again after ten minutes or three days - with
// nobody asking, the money of a won, a lost and a VOID round arrives once and the frame's row goes. The frame's own page (wallet-page.js) against stand-in seats and a
// stand-in federation that pays every contract out once.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { schnorr } from '@noble/curves/secp256k1.js';
import * as PL from '../src/page-lock.js';
import { identitySecretFor } from '../../arena-protocol/src/player-key.js';
import { pageCurve } from '../src/page-curve.js';
import { dealHandout, encodeHandout } from '../../arena-protocol/src/handout.js';
import { WALLET_FRAME_PROTO, sealWallet, walletFrameClient } from '../src/wallet-frame.js';
import { pocketLobby, startPocketLobby, keepPocketSeed } from '../src/pocket-lobby.js';
import { encodeRoundContract, roundId } from '../../arena-protocol/src/contracts.js';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';
import { refundKeyOf, lockFieldsToJson } from '../../arena-protocol/src/stake-lock.js';
import { inviteForGuardians } from '../../arena-node/src/invite.js';
import { pocketTicketAsk } from '../../arena-node/src/pocket-door.js';
import { openStore } from '../../arena-node/src/store.js';
import { Round } from '../../arena-node/src/round.js';
import { contractFor } from '../../arena-node/test/window-fixture.js';

const MIN = 60_000, DAY = 86_400_000, SEATS = [1, 2, 3, 4, 5, 6, 7].map((n) => { const sk = new Uint8Array(32).fill(n); return { sk, pk: schnorr.getPublicKey(sk), hex: toHex(schnorr.getPublicKey(sk)) }; });
const NODES = SEATS.map((s, i) => ({ node: s.hex, endpoint: `https://seat${i + 1}.example` })), SEAT1 = NODES[0].endpoint, LOGIN = 'https://arena-verify.github.io';
const LOCK_TX = 'cd'.repeat(32), OTHER = '08'.repeat(32), PAY_TX = 'ef'.repeat(32), SEED = '09'.repeat(32), START = 3_000_000n, STAKE = 100_000n, PAYOUT = 190_000n;
const wait = (ms) => new Promise((ok) => setTimeout(ok, ms));
const storageOf = () => { const m = new Map(); return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => { m.set(k, String(v)); }, removeItem: (k) => { m.delete(k); }, key: (i) => [...m.keys()][i] ?? null, get length() { return m.size; }, keys: () => [...m.keys()] }; };
const realNow = Date.now.bind(Date), realEvery = globalThis.setInterval; let shift = 0; Date.now = () => realNow() + shift;
// the relay the frame asks for a wallet's restore point (kanban #6019): it keeps none, and no test asks the real one
globalThis.WebSocket = class extends EventTarget { constructor() { super(); setTimeout(() => this.onopen && this.onopen(), 0); } close() {} send(t) { const m = JSON.parse(t); setTimeout(() => this.onmessage && this.onmessage({ data: JSON.stringify(m[0] === 'REQ' ? ['EOSE', m[1]] : ['OK', m[1].id, true, '']) }), 0); } };
const dir = mkdtempSync(join(tmpdir(), 'arena-frame-dues-'));
writeFileSync(join(dir, 'blwp_lock_client.js'), 'export const LockClient = { join: async (i, f, k, st) => { globalThis.FED_JOINED = (globalThis.FED_JOINED || 0) + 1; if (globalThis.FED_STORE) st.put("aa", "01"); await globalThis.FED_JOINING; return globalThis.FED_CLIENT(); }, recover: async (i, f, k, st) => { st.put("2f", "c0"); st.put("31", "00"); globalThis.FED_RECOVERED = (globalThis.FED_RECOVERED || 0) + 1; await globalThis.FED_RESTORED; return globalThis.FED_CLIENT(); }, lockAllowanceMsat: () => "0" };');
writeFileSync(join(dir, 'package.json'), '{"type":"module"}');
let tabs = 0;
const WK = 'ee'.repeat(32), disk = new Map();
// this browser's IndexedDB, as remember-login.js idbKv uses it
const idb = { open: (name) => { const q = {}, s = disk.get(name) || disk.set(name, new Map()).get(name); setTimeout(() => { q.result = { close() {}, transaction: () => { const t = { objectStore: () => ({ get: (k) => ({ result: s.get(k) }), put: (v, k) => { s.set(k, v); return {}; }, delete: (k) => { s.delete(k); return {}; } }) }; setTimeout(() => t.oncomplete(), 0); return t; } }; q.onsuccess(); }, 0); return q; } };

// ONE PLAYER, ONE ROUND: its seats, its federation, the frame's storage at the login origin
function scene({ named = true } = {}) {
  shift = 0; disk.clear(); globalThis.indexedDB = undefined; globalThis.FED_RESTORED = null; const t0 = Date.now(), local = storageOf();
  const contract = { ...contractFor(SEATS.map((s) => s.pk), 600000n, ['http://x']), protocolVersion: 42, stakeMsat: STAKE, entryCloseMs: BigInt(t0 + 5 * MIN) };
  const rid = roundId(contract), ridHex = toHex(rid), contractHex = toHex(encodeRoundContract(contract)), bytes = encodeRoundContract(contract);
  const fed = { bal: START, held: new Map(), paid: [], notes: new Map(), sends: new Map(), taken: new Set() }, block = () => 1000 + Math.floor((Date.now() - t0) / (10 * MIN)), S = { settled: null, lock: null, asked: 0 };
  const stored = (tx, i) => { if (fed.down) throw new Error('no guardian answered'); const h = fed.held.get(`${tx}:${i}`); return h ? { contract_id: h.id, blocks_left: Math.max(0, h.until - block()) } : null; };
  globalThis.FED_CLIENT = () => ({
    async balanceMsat() { return String(fed.bal); }, async withdrawableMsat() { return String(fed.bal); }, async issuingDetail() { return '[]'; },
    async sendEcash(m, intent) { const ecash = `notes:${m}:${fed.sends.size}`; fed.bal -= BigInt(m); fed.notes.set(ecash, BigInt(m)); fed.sends.set(intent, ecash); if (fed.sending) await fed.sending(); return JSON.stringify({ ecash }); },
    async sentEcash(intent) { return JSON.stringify(fed.sends.has(intent) ? { ecash: fed.sends.get(intent) } : null); },
    async awaitReceive(op) { return fed.word ? fed.word(op) : 'Expired'; },
    async receiveEcash(e) { if (fed.taken.has(e)) return '{"state":"AlreadyReceived"}'; fed.taken.add(e); if (!fed.notes.has(e)) return '{"state":"Rejected"}'; fed.bal += fed.notes.get(e); fed.notes.delete(e); return '{"state":"Success"}'; },
    async lockStatus(tx, i) { return JSON.stringify({ block_count: block(), stored: stored(tx, i) }); },
    async redeem(tx, i, fields, contractId) { const before = String(fed.bal), h = fed.held.get(`${tx}:${i}`); if (!h) return JSON.stringify({ forfeit_verifies: true, accepted: false, error: 'not held' });
      fed.held.delete(`${tx}:${i}`); fed.bal += h.msat; fed.paid.push(h.msat); return JSON.stringify({ forfeit_verifies: true, accepted: true, amount_msat: Number(h.msat), balance_before: before, balance_after: String(fed.bal), stored_after: null }); },
    async refund(tx, i, fields) { const was = stored(tx, i), before = String(fed.bal); await wait(5); const now = stored(tx, i);
      if (!now || now.blocks_left > 0) return JSON.stringify({ accepted: false, stored_before: now, error: 'not held' });
      const { msat } = fed.held.get(`${tx}:${i}`); fed.held.delete(`${tx}:${i}`); fed.bal += msat; fed.paid.push(msat); return JSON.stringify({ accepted: true, txid: 'aa'.repeat(32), stored_before: was, balance_before: before, balance_after: String(fed.bal) }); } });
  const more = new Map(), also = (c) => more.set(toHex(roundId(c)), encodeRoundContract(c));   // further rounds of the same seats
  const doors = SEATS.map((s) => { const r = new Round(openStore(':memory:'), () => Date.now()); Object.defineProperty(r, 'pubkey', { value: s.pk }); r.get = (x) => (toHex(x) === ridHex ? { contract: bytes } : more.has(toHex(x)) ? { contract: more.get(toHex(x)) } : null); return r; });
  const json = (status, b) => new Response(JSON.stringify(b), { status });
  globalThis.fetch = async (url, init) => {
    const u = new URL(String(url)), i = NODES.findIndex((n) => n.endpoint === u.origin); S.asked += 1; if (i < 0 || S.down) throw new TypeError('Failed to fetch');
    if (u.pathname === '/pocket-ticket') { if (S.slow) { shift += S.slow; S.slow = 0; } const got = pocketTicketAsk(JSON.parse(init.body), { round: doors[i], censusFor: () => ({ ok: true, entries: [{ pubkey: SEATS[0].pk, bondSats: 5000n }] }), sign: (d) => schnorr.sign(d, SEATS[i].sk) }); return json(got.status, got.body); }
    if (u.pathname === '/lock-settlement') return json(200, S.settled ? { state: 'ACCEPTED', txid: PAY_TX, moved: { payouts: S.settled } } : { state: 'NONE' });
    // a round whose seats took no entry (`S.refuses`: 'round', refused as a whole, or 'entry', still offered): server.js POST /refused-lock and its forfeit
    if (S.refuses) { const back = S.refuses === 'round' || Date.now() >= t0 + 5 * MIN + 120000;
      if (u.pathname === '/refused-lock') { S.returns = (S.returns || 0) + 1; if (!back) return json(409, 'its entries are not closed long enough'); S.kept = true; return json(201, 'kept for its return'); }
      if (u.pathname === '/stake-lock') return json(200, S.kept ? [S.lock] : []);
      if (u.pathname === '/forfeit' && S.kept) return json(200, { signature: toHex(schnorr.sign(fromHex('c0'.repeat(32)), SEATS[1].sk)), contractId: 'c0'.repeat(32), claimPk: toHex(Uint8Array.from([2, ...SEATS[1].pk])) }); }
    if (u.pathname === '/stake-lock') return json(200, named && S.lock ? [S.lock] : []);
    return json(u.pathname === '/forfeit' ? 409 : 404, 'no');
  };
  // the lobby at SEAT1 opened: the wallet frame loaded in it and paired
  // `handed`: as after a hand-over, which left { seed, key } sealed at the node (the wallet key in the cookie unless `blocked`); else paired by the login page's message
  const open = async (seed = SEED, handed = null, nodes = NODES) => {
    const heard = [], told = [], waiting = new Map(), tab = { passes: [], reloads: 0 };
    globalThis.localStorage = local; globalThis.document = { cookie: handed && !handed.blocked ? `arena_wk=${WK}` : '', referrer: '', addEventListener() {} };
    globalThis.location = { origin: LOGIN, href: pathToFileURL(join(globalThis.FRAME_DIR || dir, 'wallet.html')).href, ancestorOrigins: [SEAT1], reload: () => { tab.reloads += 1; } };
    const invite = inviteForGuardians(contract.federationId, [{ peer: 0, url: 'wss://guardian.example' }]), sealed = handed ? await sealWallet(handed.key || WK, { seed, nwc: null, nodes: NODES, federation: invite, made: handed.made }) : null;
    const parent = { postMessage: (m) => { told.push(m); if (handed && m.wantsSealed) setTimeout(() => { for (const f of heard) f({ origin: SEAT1, source: parent, data: { proto: WALLET_FRAME_PROTO, t: 'sealed', sealed, login: `${LOGIN}/verify.html` } }); }, handed.after || 0); if (waiting.has(m.id)) waiting.get(m.id)(m); } };
    globalThis.window = { parent, top: {}, addEventListener: (n, f) => { if (n === 'message') heard.push(f); else if (n === 'error') tab.broke = (error) => f({ error }); } };
    globalThis.setInterval = (f, ms, ...a) => { if (ms === 60000) { tab.passes.push(f); return 0; } return realEvery(f, ms, ...a); };
    const page = await import(`../src/wallet-page.js?tab=${++tabs}`); page.useFrameHooks({ committeeOf: async () => ({ ok: true, seats: NODES.map((n) => ({ pubkey: n.node, endpoint: n.endpoint })) }) });
    await wait(20);
    if (!handed) for (const f of heard) await f({ origin: LOGIN, source: {}, data: { proto: WALLET_FRAME_PROTO, t: 'paired', seed, nwc: null, nodes, federation: invite } });
    let n = 0; tab.ask = (name, args) => new Promise((ok) => { const id = `q${tabs}-${++n}`; waiting.set(id, ok); for (const f of heard) f({ origin: SEAT1, source: parent, data: { proto: WALLET_FRAME_PROTO, id, ask: name, args } }); });
    // the lobby's side over the same frame, as the page makes it (pocket-lobby.js)
    tab.client = (longMs = 3000) => { let on; const frame = { postMessage: (m) => { waiting.set(m.id, (d) => on({ source: frame, origin: LOGIN, data: d })); for (const f of heard) f({ origin: SEAT1, source: parent, data: m }); } };
      return walletFrameClient(frame, `${LOGIN}/x`, { listen: (f) => { on = f; }, ms: Math.min(2000, longMs), longMs }); };
    tab.lobby = (longMs) => pocketLobby({ client: tab.client(longMs), sessionSeedHex: '05'.repeat(32), curve: pageCurve, verify: pageCurve.verify });
    // the pairing popup's message, as verify-pocket.js pairOpener sends it: the seed and the wallet key, no time of creation
    const caught = globalThis.setInterval;
    tab.popup = async (of = seed) => { globalThis.setInterval = caught; for (const f of heard) await f({ origin: LOGIN, source: {}, data: { proto: WALLET_FRAME_PROTO, t: 'paired', seed: of, nwc: null, nodes, federation: invite, walletKey: WK } }); await wait(250); globalThis.setInterval = realEvery; };
    tab.told = told; tab.pass = async () => { for (const f of tab.passes) f(); await wait(250); };
    if (handed && handed.now) return tab;   // its passes are still caught here
    await wait(250); globalThis.setInterval = realEvery; return tab;
  };
  const rows = () => local.keys().filter((k) => k.includes(ridHex));
  // the paid entry, as the lobby makes it: the pocket funded, its lock made under the frame's key and handed over
  const stake = async (tab, hand = true) => {
    const got = await tab.ask('pocket.fund', { contract: contractHex, needMsat: '120000', session: 'ab'.repeat(32), order: 0 }); assert.equal(got.ok, true, got.why); fed.notes.delete(got.ecash);   // the lobby's from here on
    const pk = fromHex(got.player), refundPk = refundKeyOf(pk), nine = new Uint8Array(32).fill(9), dealt = await dealHandout({ preimage: nine, signerNodes: contract.nodes, roundId: rid, playerPubkey: pk, ephemeralSecret: nine, ephemeralPubkey: pageCurve.pointX(nine), coefficients: [5n, 6n, 7n, 8n], needed: 5, curve: pageCurve });
    const lock = { outpoint: { txid: fromHex(LOCK_TX), outIdx: 0n }, fields: { paymentImage: { kind: 'point', bytes: dealt.handout.commitments[0] }, amountMsat: STAKE, claimPk: Uint8Array.from([2, ...SEATS[1].pk]), refundPk, expiration: block() + 144 } };
    fed.held.set(`${LOCK_TX}:0`, { id: 'c0'.repeat(32), msat: STAKE, until: block() + 144 });
    S.lock = { entryId: 'ee'.repeat(32), outpoint: `${LOCK_TX}:0`, fields: lockFieldsToJson(lock.fields), contractId: 'c0'.repeat(32) };
    const vault = storageOf(); PL.saveLock(vault, { roundId: rid, playerPubkey: pk, stake: { preimage: nine, body: encodeHandout(dealt.handout) }, lock });
    const raw = PL.savedLockRaw ? PL.savedLockRaw(vault, { roundId: rid, playerPubkey: pk }) : null;
    return { mine: toHex(refundPk), raw, vault, handed: hand && await tab.ask('pocket.lock', { contract: contractHex, order: 0, lock: raw }) };
  };
  const settle = (to, paid) => { fed.held.delete(`${LOCK_TX}:0`); S.settled = [{ kind: 'qualifier', pk: to, msat: String(PAYOUT) }]; if (paid) fed.held.set(`${PAY_TX}:0`, { id: 'd0'.repeat(32), msat: PAYOUT, until: 0 }); };
  const fund = (tab, confirms = true) => tab.ask('pocket.fund', { contract: contractHex, needMsat: '120000', session: 'ab'.repeat(32), order: 0, confirms });
  return { also, contract, fund, ridHex, fed, S, open, stake, settle, rows, local, contractHex, at: (ms) => { shift = ms; } };
}

for (const [when, ms] of [['10 minutes', 10 * MIN], ['3 days', 3 * DAY]]) {
  test(`won, the tab closed and the lobby opened again after ${when}: the payout is in the main wallet once, the row is gone`, async () => {
    const s = scene(), { mine } = await s.stake(await s.open()), base = s.fed.bal; s.settle(mine, true); s.at(ms);
    const b = await s.open(); await b.pass(); await b.pass();
    assert.deepEqual([s.fed.bal - base, s.fed.paid], [PAYOUT, [PAYOUT]]); assert.deepEqual(s.rows(), []);
    const n = s.S.asked; await b.pass(); assert.equal(s.S.asked, n, 'nobody is asked for it any more');
  });
  test(`lost, opened again after ${when}: nothing arrives, the row is gone`, async () => {
    const s = scene(); await s.stake(await s.open()); const base = s.fed.bal; s.settle('02' + 'ac'.repeat(32), true); s.at(ms);
    const b = await s.open(); await b.pass(); assert.equal(s.fed.bal, base); assert.deepEqual(s.rows(), []);
  });
}
for (const named of [true, false]) test(`VOID, never settled${named ? '' : ', and no seat ever named the lock'}: the row waits for the lock's time, the stake comes back once, then the row goes`, async () => {
  const s = scene({ named }), { handed } = await s.stake(await s.open()), base = s.fed.bal;
  s.at(10 * MIN); await (await s.open()).pass(); assert.equal(s.fed.bal, base, 'not before the lock\'s time is over'); assert.ok(s.rows().length > 0, 'the row stays');
  s.at(3 * DAY); const b = await s.open(); await b.pass(); await b.pass();
  assert.deepEqual([s.fed.bal - base, s.fed.paid], [STAKE, [STAKE]]); assert.equal(handed.ok, true, handed.why);
  s.at(8 * DAY); await (await s.open()).pass(); assert.deepEqual([s.fed.paid, s.rows()], [[STAKE], []]);
});
test('two tabs at once, and a lobby that asks beside them: the money arrives once', async () => {
  const s = scene(), { mine } = await s.stake(await s.open()), base = s.fed.bal; s.settle(mine, true); s.at(10 * MIN);
  const [a, b] = [await s.open(), await s.open()]; await Promise.all([a.pass(), b.pass(), b.ask('collect', { contract: s.contractHex, order: 0 })]); await a.pass(); await b.pass();
  assert.deepEqual([s.fed.bal - base, s.fed.paid], [PAYOUT, [PAYOUT]]); assert.deepEqual(s.rows(), []);
});
test('a federation that cannot be read: the row stays, however old, and is collected later', async () => {
  const s = scene(), { mine } = await s.stake(await s.open()), base = s.fed.bal; s.settle(mine, true); s.fed.down = true; s.at(30 * DAY);
  await (await s.open()).pass(); assert.equal(s.fed.bal, base); assert.ok(s.rows().length > 0);
  s.fed.down = false; s.at(31 * DAY); const b = await s.open(); await b.pass(); await b.pass(); assert.equal(s.fed.bal - base, PAYOUT); assert.deepEqual(s.rows(), []);
});
test("nobody of the round's seats can be reached for a month: the row of a won round stays; another player on the device in between takes nothing away", async () => {
  const s = scene(), { mine } = await s.stake(await s.open()), base = s.fed.bal; s.settle(mine, true); s.S.down = true; s.fed.held.delete(`${LOCK_TX}:0`); s.at(30 * DAY);
  await (await s.open()).pass(); assert.ok(s.rows().length > 0, 'silent seats are no word'); s.S.down = false;
  const kept = s.rows(); await (await s.open(OTHER)).pass(); assert.deepEqual(s.rows(), kept); assert.equal(s.fed.bal, base);
  s.at(31 * DAY); const b = await s.open(); await b.pass(); await b.pass(); assert.deepEqual([s.fed.bal - base, s.rows()], [PAYOUT, []]);
});
test('the store has a bound: with no room for the row nothing is paid; the page gets no answer beyond yes or no, and a lock of another key is not kept', async () => {
  const { DUE_PREFIX, DUE_ROWS_MAX, frameDues } = await import('../src/frame-dues.js'), s = scene(), tab = await s.open();
  const who = `${DUE_PREFIX}${idOf(SEED).slice(0, 16)}.`; for (let i = 0; i < DUE_ROWS_MAX; i++) { s.local.setItem(`${who}${i.toString(16).padStart(64, '0')}.0`, '{}'); s.local.setItem(`${DUE_PREFIX}${'11'.repeat(8)}.${i}`, '{}'); }
  const no = await tab.ask('pocket.fund', { contract: s.contractHex, needMsat: '120000', session: 'ab'.repeat(32), order: 0 });
  assert.equal(no.ok, false); assert.match(no.why, /nothing was paid/); assert.equal(s.fed.bal, START);
  s.local.removeItem(`${who}${'0'.repeat(64)}.0`); const { handed, raw } = await s.stake(tab);
  assert.deepEqual(Object.keys(handed).sort(), ['id', 'ok', 'proto']);
  assert.equal((await tab.ask('pocket.lock', { contract: s.contractHex, order: 1, lock: raw })).ok, false, 'order 1 has another round key');
  const full = { ...s.local, get length() { return s.local.length; }, setItem() { throw new Error('quota'); } }; assert.equal(frameDues({ storage: full, player: '11'.repeat(32) }).keep('ab'.repeat(32), 0, s.contractHex), false, 'a full browser');
});
test('the lobby hands the entry\'s lock to the frame right after it is made, with functions its bundle has, and an entry never fails on it', async () => {
  const page = readFileSync(new URL('../../../src/arena-ui/index.html', import.meta.url), 'utf8'), bundle = readFileSync(new URL('../tools/bundle.js', import.meta.url), 'utf8');
  const a = page.indexOf("            if (window.ARENA_POCKET && player.framed) Promise"), code = page.slice(a, page.indexOf('\n            // ', a)); assert.ok(a > page.indexOf('const made = await ARENACLIENT.lockStake('));
  for (const [, f] of code.matchAll(/ARENACLIENT\.(\w+)/g)) assert.match(bundle, new RegExp(`\\b${f}: ${f}\\b`), f);
  const got = [], run = (lock) => new Function('window', 'ARENACLIENT', 'player', 'named', 'vault', code)({ ARENA_POCKET: { lock } }, { toHex: String, fromHex: String, encodeRoundContract: () => 'cc', savedLockRaw: () => 'raw' }, { framed: true, order: 2 }, {}, () => null);
  run(async (...x) => { got.push(x); }); run(() => { throw new Error('gone'); }); await wait(5); assert.deepEqual(got, [['cc', 2, 'raw']]);
});

// kanban #5414: THE NOTES OF A POCKET NOBODY TOOK
test('#5414 the answer comes after the lobby gave up: the notes are back in the main wallet by themselves, and the round can be paid again', async () => {
  const s = scene(), a = await s.open(); s.fed.sending = async () => { shift += 100_000; }; const late = await s.fund(a); assert.equal(late.ok, true, late.why); s.fed.sending = null;
  assert.equal(s.fed.bal, START - 120_000n); await a.pass(); assert.equal(s.fed.bal, START - 120_000n, 'not while a lobby may still take them');
  shift += 130_000; await a.pass(); assert.equal(s.fed.bal, START, 'back'); await a.pass(); assert.equal(s.fed.bal, START, 'once');
  const again = await s.fund(a); assert.equal(again.ok, true, again.why); assert.equal(s.fed.bal, START - 120_000n);
});
for (const [name, took, confirmed, back] of [['before the lobby took the notes', false, false, true], ['after it took them, not yet confirmed', true, false, false], ['after it confirmed them', true, true, false]]) test(`#5414 the tab closed ${name}: the next frame ${back ? 'takes them back' : 'moves nothing'}`, async () => {
  const s = scene(), a = await s.open(), got = await s.fund(a); assert.equal(got.ok, true, got.why);
  if (took) s.fed.notes.delete(got.ecash); if (confirmed) assert.equal((await a.ask('pocket.taken', { round: s.ridHex, session: 'ab'.repeat(32) })).ok, true);
  s.at(4 * MIN); const b = await s.open(); await b.pass(); assert.equal(s.fed.bal, back ? START : START - 120_000n); assert.equal(s.fed.taken.size, confirmed ? 0 : 1);
  assert.ok(!s.local.keys().some((k) => k.startsWith('arena.wallet.sent.')), 'no notes are left lying');
});
test('#5414 no room for the notes after the send: the wallet names them by the send, and they come back', async () => {
  const s = scene(), a = await s.open(), set = s.local.setItem; s.local.setItem = (k, v) => { if (String(v).includes('notes:')) throw new Error('quota'); set(k, v); };
  assert.equal((await s.fund(a)).ok, true); shift += 130_000; await a.pass(); assert.equal(s.fed.bal, START);
});
test('#5414 no funding is started that cannot end in time: a wallet still being restored says so at once, a slow one pays nothing', async () => {
  const s = scene(); let restored; globalThis.FED_RESTORED = new Promise((ok) => { restored = ok; }); const a = await s.open(), t = realNow(), no = await s.fund(a);
  assert.equal(no.ok, false); assert.match(no.why, /being restored on this device/); assert.ok(realNow() - t < 1000); restored(); await wait(100);
  s.S.slow = 70_000; const slow = await s.fund(a); assert.equal(slow.ok, false); assert.match(slow.why, /too long.*nothing was paid/); assert.equal(s.fed.bal, START); assert.equal(s.fed.sends.size, 0);
  const ok = await s.fund(a); assert.equal(ok.ok, true, ok.why);
});

// kanban #5414: THE FRAME RUNS THE ACCOUNT THAT IS SIGNED IN NOW
const idOf = (seed) => toHex(pageCurve.pointX(identitySecretFor(fromHex(seed))));
for (const blocked of [false, true]) test(`#5414 a second account signs in on the same browser${blocked ? ' (cookies kept from the frame)' : ''}: the frame is his, before any ask is answered; pockets and tickets stay with their player`, async () => {
  const s = scene(); globalThis.indexedDB = idb; const a = await s.open(SEED, {}); assert.equal((await a.ask('hello')).player, idOf(SEED)); assert.equal((await s.fund(a)).ok, true);
  const b = await s.open(OTHER, { blocked, after: 60, now: true }); let early = null; b.ask('hello').then((x) => { early = x; }); await wait(300); assert.equal(early, null, 'nobody answers before the hand-over was read');
  assert.equal((await b.ask('hello')).player, idOf(OTHER)); assert.deepEqual((await b.ask('pockets')).pockets, []); assert.equal((await s.fund(b)).ok, true, 'his own pocket of the same round');
  assert.equal((await (await s.open(OTHER, { blocked: true })).ask('hello')).player, idOf(OTHER), 'kept from now on');
  const back = await s.open(SEED, { blocked }); assert.equal((await back.ask('hello')).player, idOf(SEED)); assert.equal((await back.ask('pockets')).pockets.length, 1);
});
test('#5414 a hand-over the frame cannot open: it does not run the account it kept, it asks for the player\'s tap', async () => {
  const s = scene(); globalThis.indexedDB = idb; await s.open(SEED, {}); const b = await s.open(OTHER, { key: 'dd'.repeat(32), blocked: true, now: true }); let got = null; b.ask('hello').then((x) => { got = x; }); await wait(400);
  assert.equal(got, null); assert.equal(b.told.at(-1).needsTap, true); assert.ok(!b.told.some((m) => m.paired));
});

// kanban #5414: NOTES THE FEDERATION REFUSES ARE NOT A STAKE
const take = (s) => async (e) => { const was = s.fed.notes.delete(e); return { state: was ? 'Success' : 'Rejected' }; };
test('#5414 the lobby gave up before the answer came: no money is out of both wallets, and it is told nothing was funded', async () => {
  const s = scene(), a = await s.open(); s.fed.sending = () => wait(700); const r = await a.lobby(400).fund({ contractHex: s.contractHex, needMsat: 120000n, receive: take(s) }); assert.equal(r.ok, false);
  await wait(800); shift += 130_000; await a.pass(); assert.equal(s.fed.bal, START);
});
test('#5414 funded in time: the lobby confirms the notes, and they are never taken back', async () => {
  const s = scene(), a = await s.open(), r = await a.lobby().fund({ contractHex: s.contractHex, needMsat: 120000n, receive: take(s) }); assert.equal(r.ok, true, r.why); await wait(50);
  assert.ok(!s.local.keys().some((k) => k.startsWith('arena.wallet.sent.'))); shift += 130_000; await a.pass(); assert.equal(s.fed.bal, START - 120_000n);
});
test('#5414 notes already spent at another node: not funded, the player is told, the wallet is read back once and pays nothing meanwhile, and no second pocket goes out for the round', async () => {
  const s = scene(), a = await s.open(), n = globalThis.FED_RECOVERED; s.fed.sending = async () => { s.fed.notes.clear(); };
  const r = await a.lobby().fund({ contractHex: s.contractHex, needMsat: 120000n, receive: take(s) }); s.fed.sending = null;
  assert.equal(r.ok, false); assert.match(r.why, /used elsewhere and is being restored here now: nothing was staked/); assert.ok(r.why.length <= 140);
  assert.match((await s.fund(a)).why, /being restored/); await wait(3600); assert.equal(globalThis.FED_RECOVERED, n + 1, 'read back once');
  assert.match((await s.fund(a)).why, /already funded/, 'the frame cannot tell them from notes the page took'); assert.equal(s.fed.sends.size, 1);
});
test('#5414 with the pocket on, the lobby merges old pockets only, never a main phrase kept at the node', () => {
  const page = readFileSync(new URL('../../../src/arena-ui/index.html', import.meta.url), 'utf8'), line = page.split('\n').find((l) => l.includes('const phrases = kept.filter(')), kept = [{ hex: 'aa'.repeat(32), from: 'imported' }, { hex: 'bb'.repeat(32), from: 'pocket' }, { hex: 'cc'.repeat(32) }];
  const of = (pocket) => new Function('kept', 'window', `${line}; return phrases.map((x) => x.hex.slice(0, 2)).join(' ');`)(kept, { ARENA_POCKET: pocket }); assert.equal(of({}), 'bb'); assert.equal(of(null), 'aa bb cc');
});

// kanban #5414: A LOCK THE FRAME NEVER HEARD OF, AND A ROW NOT DROPPED ON ONE SEAT'S WORD
const reopened = (s, tab, vault) => { const session = storageOf(); keepPocketSeed(session); vault.setItem('arena.wallet.frame', `${LOGIN}/wallet.html`); vault.setItem('arena.wallet.login', `${LOGIN}/verify.html`);
  const p = startPocketLobby({ win: {}, doc: {}, session, local: vault, mount: () => ({ client: tab.client(), state: { paired: true }, ready: Promise.resolve() }) }); p.stop(); return wait(150); };
for (const kind of ['saved', 'intent']) test(`#5414 the tab closed in the lock (${kind}), before the frame was handed it, and no seat names it: the next lobby hands it over, and the stake comes back after its time`, async () => {
  const s = scene({ named: false }), { raw, vault } = await s.stake(await s.open(), false), base = s.fed.bal, [key] = vault.keys().filter((k) => k.startsWith('arena.lock.saved.')), j = JSON.parse(raw);
  if (kind === 'intent') { vault.removeItem(key); vault.setItem(key.replace('.saved.', '.intent.'), JSON.stringify({ atMs: 1, txid: j.outpoint.txid, body: j.body, claimPk: j.fields.claimPk, refundPk: j.fields.refundPk, outputs: [{ role: 'stake', outIdx: 0, amountMsat: j.fields.amountMsat, expiration: j.fields.expiration }] })); }
  s.at(10 * MIN); await reopened(s, await s.open(), vault); s.at(3 * DAY); const b = await s.open(); await b.pass(); await b.pass(); assert.deepEqual([s.fed.bal - base, s.fed.paid], [STAKE, [STAKE]]);
  s.at(8 * DAY); await (await s.open()).pass(); assert.deepEqual(s.rows(), []);
});
test('#5414 one listed seat says there is no settlement: the row of a won round stays, and is collected when the seats are heard', async () => {
  const s = scene(), { mine } = await s.stake(await s.open()), base = s.fed.bal; s.settle(mine, true); const is = s.S.settled; s.S.settled = null; s.at(8 * DAY);
  await (await s.open(SEED, null, [NODES[1]])).pass(); assert.ok(s.rows().length > 0); s.S.settled = is; const b = await s.open(); await b.pass(); await b.pass(); assert.equal(s.fed.bal - base, PAYOUT);
});

test('#5414 an open deposit holds the read-back up until it is claimed or its invoice is over: its claim lives in the store the read-back empties', async () => {
  const { decodeBolt11 } = await import('../../arena-protocol/src/bolt11.js'), row = (s, atMs) => { const fed = toHex(s.contract.federationId), k = `arena.deposit.pending.${fed}.${'0d'.repeat(32)}`; s.local.setItem(k, JSON.stringify([{ operation: '0d'.repeat(32), atMs, invoice: 'lntb-kept', msat: '1000000' }])); return k; };
  const refused = async (s, a) => { s.fed.sending = async () => { s.fed.notes.clear(); }; const r = await a.lobby().fund({ contractHex: s.contractHex, needMsat: 120000n, receive: take(s) }); s.fed.sending = null; assert.match(r.why, /being restored/); };
  const s = scene(), a = await s.open(), n = globalThis.FED_RECOVERED, k = row(s, Date.now()); await refused(s, a); await wait(3600); assert.equal(globalThis.FED_RECOVERED, n, 'not read back under the open deposit');
  assert.match((await a.ask('deposit', { msat: '5000' })).why, /still have an open invoice over 1000 sat/, 'no second one of another amount'); assert.equal((await a.ask('deposit', { msat: '1000000' })).invoice, 'lntb-kept', 'the open one is shown again');
  // paid play goes on meanwhile; a spent note is refused again and stakes nothing, and every sat of this wallet is there after the read-back
  assert.equal((await a.ask('balance')).ok, true); const next = { ...s.contract, stakeMsat: s.contract.stakeMsat, entryCloseMs: s.contract.entryCloseMs - 1000n }, hex2 = toHex(encodeRoundContract(next)); s.also(next);
  s.fed.sending = async () => { s.fed.notes.clear(); }; const again = await a.lobby().fund({ contractHex: hex2, needMsat: 120000n, receive: take(s) }); s.fed.sending = null; assert.equal(again.ok, false); assert.match(again.why, /nothing was staked/); assert.ok(!s.local.keys().some((x) => x.startsWith('arena.wallet.sent.')));
  s.local.removeItem(k); await a.pass(); await wait(3600); assert.equal(globalThis.FED_RECOVERED, n + 1, 'claimed: read back then');
  const t = scene(), b = await t.open(), m = globalThis.FED_RECOVERED; row(t, Date.now() - 80 * MIN); await refused(t, b); await wait(3600); assert.equal(globalThis.FED_RECOVERED, m + 1, 'a row of an invoice long over holds nothing'); assert.equal((await t.fund(b)).restoring, undefined);
  assert.equal(decodeBolt11('lnbc2500u1pvjluezpp5qqqsyqcyq5rqwzqfqqqsyqcyq5rqwzqfqqqsyqcyq5rqwzqfqypqdq5xysxxatsyp3k7enxv4jsxqzpuaztrnwngzn3kdzw5hydlzf03qdgm2hdq27cqv3agm2awhz5se903vruatfhq77w3ls4evs3ch9zw97j25emudupq63nyw24cg27h2rspfj9srp').expirySecs, 60);
});
test('#5414 an entry paid from sats the lobby still held (no pocket funded), its first lock hand-over lost: the frame has its row from the key on, and the stake comes back', async () => {
  const s = scene({ named: false }), { raw, vault } = await s.stake(await s.open(), false), base = s.fed.bal; for (const k of s.local.keys()) if (k.startsWith('arena.wallet.due.')) s.local.removeItem(k);   // as if nothing was funded
  const a = await s.open(); assert.equal((await a.ask('pocket.key', { contract: s.contractHex, order: 0 })).ok, true); assert.ok(raw); s.at(10 * MIN); await reopened(s, await s.open(), vault);
  s.at(3 * DAY); const b = await s.open(); await b.pass(); await b.pass(); assert.deepEqual([s.fed.bal - base, s.fed.paid], [STAKE, [STAKE]]);
});

// kanban #6019: A WALLET MADE JUST NOW IS OPENED WITHOUT READING THE FEDERATION'S HISTORY - and in any doubt it is read
const opens = async (f) => { const r = globalThis.FED_RECOVERED || 0, j = globalThis.FED_JOINED || 0, out = await f(); return { out, read: (globalThis.FED_RECOVERED || 0) - r, joined: (globalThis.FED_JOINED || 0) - j }; };
const withStore = (f) => async () => { globalThis.indexedDB = idb; globalThis.FED_STORE = true; try { await f(); } finally { globalThis.FED_STORE = false; } };
test('#6019 made just now: opened as new, paid at once; a reload with the same hand-over opens the kept wallet again, nothing is read back', withStore(async () => {
  const s = scene(), made = Date.now(), a = await opens(() => s.open(SEED, { made })); globalThis.indexedDB = idb; assert.deepEqual([a.read, a.joined], [0, 1]); assert.equal((await s.fund(a.out)).ok, true);
  const b = await opens(() => s.open(SEED, { made })); assert.equal(b.read, 0); shift += 10 * MIN; assert.equal((await opens(() => s.open(SEED, { made }))).read, 0, 'later too: this copy is whole');
}));
for (const [why, made, before] of [['no mark', () => undefined], ['two minutes old', () => Date.now() - 121_000], ['from a clock ahead', () => Date.now() + 60_000], ['not a number', () => 'now'], ['opened here before, its store gone', () => Date.now(), (s) => s.local.setItem(`arena.frame.opened.${SEED.slice(0, 16)}`, '1')]])
  test(`#6019 in doubt (${why}): read back in full`, withStore(async () => { const s = scene(); globalThis.indexedDB = idb; if (before) before(s); assert.equal((await opens(() => s.open(SEED, { made: made() }))).read, 1); }));
test('#6019 made just now, the open still under way while the lobby asks for the balance: never said to be restoring, and nothing is read then or at the next open', withStore(async () => {
  const s = scene(), made = Date.now(); let go; globalThis.FED_JOINING = new Promise((ok) => { go = ok; }); const got = await opens(async () => { const t = await s.open(SEED, { made }), b = t.ask('balance'); shift += 130_000; const f = s.fund(t); await wait(50); go(); assert.equal((await b).ok, true); const r = await f; assert.equal(r.restoring, undefined, r.why); return t; });
  globalThis.FED_JOINING = null; assert.equal(got.read, 0); assert.equal((await opens(() => s.open(SEED, { made }))).read, 0);
}));
test('#6019 the lock client loads for longer than the mark counts: read back in full', withStore(async () => {
  const s = scene(); globalThis.indexedDB = idb; const made = Date.now() - 119_800, got = await opens(async () => { const t = await s.open(SEED, { made, after: 240 }); await wait(200); return t; }); assert.equal(got.read, 1);
}));
test('#6019 a wallet opened as new whose payout was taken elsewhere: read back once by itself, after its rounds are done, never under an open stake', withStore(async () => {
  const s = scene(), made = Date.now(); const a = await s.open(SEED, { made }), { mine } = await s.stake(a), n = globalThis.FED_RECOVERED; s.settle(mine, false);
  // a round he never entered, of which nobody knows anything, holds nothing up for its 60 days
  const { DUE_PREFIX } = await import('../src/frame-dues.js'), never = { ...s.contract, entryCloseMs: s.contract.entryCloseMs - 1000n }; s.local.setItem(`${DUE_PREFIX}${idOf(SEED).slice(0, 16)}.${toHex(roundId(never))}.0`, JSON.stringify({ contract: toHex(encodeRoundContract(never)), order: 0, nothing: 'none', lookedMs: Date.now() })); s.at(10 * MIN); await a.pass(); assert.equal(globalThis.FED_RECOVERED, n, 'not while its round is still kept');
  s.at(12 * MIN); await a.pass(); await a.pass(); await wait(3600); assert.equal(globalThis.FED_RECOVERED, n + 1); s.at(40 * MIN); await a.pass(); await wait(200); assert.equal(globalThis.FED_RECOVERED, n + 1, 'once');
}));
test('#6019 the login page marks the first hand-over after a creation, and nothing else', async () => {
  const src = readFileSync(new URL('../src/verify-page.js', import.meta.url), 'utf8'), a = src.indexOf('  let newWalletMs = 0'), take = src.slice(a, src.indexOf('\n', src.indexOf('const takeNewWallet', a)));
  const run = new Function(`${take}; return { made: (at) => { newWalletMs = at; }, take: takeNewWallet };`)(); assert.deepEqual(run.take(), {}); run.made(Date.now()); assert.ok(Math.abs(run.take().made - Date.now()) < 1000); assert.deepEqual(run.take(), {}, 'a second node gets none');
  run.made(Date.now() - 16 * MIN); assert.deepEqual(run.take(), {}); run.made(Date.now() + 5 * MIN); assert.deepEqual(run.take(), {});
  assert.equal((src.match(/newWalletMs = madeMs/g) || []).length, 1); assert.match(src, /if \(!made\.seed\) \{ newWalletMs = madeMs; seedMade = w\.seed; \}/); assert.match(src, /if \(!\(seedMade && hex\(seedMade\) === hex\(s\)\)\) newWalletMs = 0;/);
  const { installPocket } = await import('../src/verify-pocket.js'), { openSealedWallet } = await import('../src/wallet-frame.js'), win = { location: new URL(`${LOGIN}/verify.html?pocket=1`), addEventListener() {}, document: { cookie: `arena_wk=${WK}` }, opener: null };
  const p = installPocket({ win, on: true, pairing: () => ({ seedHex: SEED, nwc: null, nodes: NODES }) }), sealed = async () => (await openSealedWallet(WK, p.handover().walletSealed)).made; await p.prepare({ made: 5 }); assert.equal(await sealed(), 5); await p.prepare({}); assert.equal(await sealed(), undefined, 'the next sealing has none');
});
test('#6019 with the wallet in the frame the tile says how far the restore is, before a game opens', async () => {
  const page = readFileSync(new URL('../../../src/arena-ui/index.html', import.meta.url), 'utf8'), a = page.indexOf('    window.ARENA_WALLET_RESTORING = (fedHex) => {'), code = page.slice(a, page.indexOf('    window.ARENA_HOSTED_READY = ', a)); let reads = 0;
  const words = 'Your wallet is being restored on this device: 21 % read. Your sats are safe; you can play as soon as it is done.', w = { ARENA_POCKET: { read: async () => { reads += 1; }, ready: async () => ({ ok: true }) }, ARENA_POCKET_BALANCE: { ok: false, restoring: true, why: words } };
  new Function('window', 'ARENACLIENT', code)(w, {}); const got = w.ARENA_WALLET_RESTORING('ab'.repeat(32)); assert.deepEqual(got, { percent: 21, words }); w.ARENA_WALLET_RESTORING(''); assert.equal(reads, 1, 'not asked at every paint');
  const l = page.indexOf('    window.ARENA_HOSTED_LOOK = async'), look = page.slice(l, page.indexOf('      const k = await window.ARENA_HOSTED_SESSION_KEY(roundIdHex, 0, 0)', l)), run = () => new Function('window', 'ARENACLIENT', `${look} return 'opened'; }; return window.ARENA_HOSTED_LOOK('ab', { stakeMsat: 1n });`)(w, { roundPays: () => true });
  await assert.rejects(run(), /21 % read.*Nothing was placed/); w.ARENA_POCKET_BALANCE = { ok: true, mainMsat: '1' }; assert.equal(await run(), 'opened');
});
test('#6019 paired by the popup (Safari): the mark comes from the hand-over\'s sealed wallet - of this very wallet, and only while it counts', withStore(async () => {
  const pair = async (age, of) => { const s = scene(), made = age === null ? undefined : Date.now() - age; globalThis.indexedDB = idb; return (await opens(async () => { const t = await s.open(SEED, { made, blocked: true }); assert.equal(t.told.at(-1).needsTap, true); await t.popup(of); assert.equal((await t.ask('hello')).player, idOf(SEED), 'the hand-over\'s account'); })).read; };
  assert.equal(await pair(0), 0); assert.equal(await pair(121_000), 1, 'the tap came too late'); assert.equal(await pair(null), 1); assert.equal(await pair(0, OTHER), 1, 'another account gets nothing from this mark');
}));

// kanban #5414: THE LOBBY COMES BACK LATE, AND ROUNDS THAT ARE OVER KEEP NOBODY OUT
test('#5414 the lock handed over on day 20: the row is still there, and the stake comes back; a row nobody ever knew a lock of goes after 60 days', async () => {
  const s = scene({ named: false }), { vault } = await s.stake(await s.open(), false), base = s.fed.bal; for (const d of [3, 8]) { s.at(d * DAY); await (await s.open()).pass(); }
  s.at(20 * DAY); await reopened(s, await s.open(), vault); const b = await s.open(); await b.pass(); await b.pass(); assert.deepEqual([s.fed.bal - base, s.fed.paid], [STAKE, [STAKE]]);
  const n = scene({ named: false }); await n.stake(await n.open(), false); n.at(59 * DAY); await (await n.open()).pass(); assert.ok(n.rows().length > 0); n.at(61 * DAY); await (await n.open()).pass(); assert.deepEqual(n.rows(), []);
});
test('#5414 one entered VOID round, its stake back: its row and its notes go after a week, not after 60 days', async () => {
  const s = scene(); await s.stake(await s.open()); const base = s.fed.bal; for (const d of [3, 4, 8]) { s.at(d * DAY); const b = await s.open(); await b.pass(); await b.pass(); } assert.deepEqual([s.fed.bal - base, s.rows()], [STAKE, []]);
});
const full = async (of, prep = () => {}) => { const { DUE_ROWS_MAX, DUE_PREFIX, frameDues } = await import('../src/frame-dues.js'), s = scene(), tab = await s.open(), rid = (i) => toHex(roundId(of(s, i))), dues = frameDues({ storage: s.local, player: idOf(SEED) });
  for (let i = 0; i < DUE_ROWS_MAX; i++) { assert.equal(dues.keep(rid(i), 0, toHex(encodeRoundContract(of(s, i)))), true); prep(s, i, rid(i)); } return { s, tab, dues, rid, has: (i) => s.local.getItem(`${DUE_PREFIX}${idOf(SEED).slice(0, 16)}.${rid(i)}.0`) !== null }; };
test('#5414 200 entered VOID rounds, all paid back within the week, their lock records still kept: a new paid entry goes through', async () => {
  const t0 = realNow(), { s, tab, dues, has } = await full((s, i) => ({ ...s.contract, entryCloseMs: BigInt(t0 - 6 * DAY + i * 30 * MIN) }), (s, i, r) => s.local.setItem(`arena.lock.saved.${r}.x`, '{}'));
  await dues.run(async () => ({ nothing: true, final: false, asked: true })); const got = await s.fund(tab); assert.equal(got.ok, true, got.why); assert.deepEqual([has(0), has(1)], [false, true]);
});
test('#5414 200 rounds never entered: the oldest gives way - never one not looked at, looked at too early, whose seats did not say where a lock is, or whose lock was handed over since', async () => {
  const t0 = realNow(), old = (s, i) => ({ ...s.contract, entryCloseMs: BigInt(t0 - 3 * DAY + i * 1000) }), f = await full(old), room = (x) => x.dues.keep('fe'.repeat(32), 0, x.s.contractHex); assert.match((await f.s.fund(f.tab)).why, /nothing was paid/, 'not looked at');
  await f.dues.run(async () => ({ nothing: true, final: false, asked: false })); assert.equal(room(f), false, 'the seats did not answer');
  shift += 20 * MIN; await f.dues.run(async () => ({ nothing: true, final: false, asked: true })); f.s.local.setItem(`arena.lock.saved.${f.rid(0)}.x`, '{}'); assert.equal(room(f), true); assert.deepEqual([f.has(0), f.has(1), f.has(2)], [true, false, true]);
  let looks = 0; shift += 20 * MIN; await f.dues.run(async () => { looks += 1; return { nothing: true, asked: true }; }); assert.ok(looks <= 2, `over: not asked again every ten minutes (${looks})`);
  const y = await full((s, i) => ({ ...s.contract, entryCloseMs: BigInt(t0 - DAY + 3600000 + i * 1000) })); await y.dues.run(async () => ({ nothing: true, final: false, asked: true })); assert.equal(room(y), false, 'within a day of the close');
});

// kanban #5414: AN INVOICE PAID JUST BEFORE THE TAB CLOSED IS CLAIMED BEFORE A READ-BACK EMPTIES THE STORE ITS CLAIM LIVES IN (the critic's D1)
for (const [name, doubt, word] of [['no read-back due', false, 300], ['a read-back due', true, 300], ['a read-back due, the federation silent', true, null]]) test(`#5414 an invoice paid, the tab closed before its claim, the player back 80 minutes later (${name}): the deposit is never lost, and paid play is not shut`, withStore(async () => {
  const s = scene(); globalThis.indexedDB = idb; await s.open(SEED, { made: Date.now() }); const fid = toHex(s.contract.federationId), op = '0d'.repeat(32), k = `arena.deposit.pending.${fid}.${op}`, base = s.fed.bal, make = globalThis.FED_CLIENT; let paid = true;
  s.local.setItem(k, JSON.stringify([{ operation: op, atMs: Date.now(), invoice: 'lnbc', msat: '5000000', phrase16: SEED.slice(0, 16) }])); if (doubt) s.local.setItem(`arena.wallet.recheck.${idOf(SEED).slice(0, 16)}`, '1');
  s.at(80 * MIN); const seen = globalThis.FED_RECOVERED || 0;   // a fresh page: another client over the same store, whose claim runs only while the store is as it was
  globalThis.FED_CLIENT = () => { const c = make(), claim = word === null ? new Promise(() => {}) : wait(word).then(() => { if (paid && (globalThis.FED_RECOVERED || 0) === seen) { paid = false; s.fed.bal += 5_000_000n; } return 'Claimed'; }); return { ...c, awaitReceive: () => claim }; };
  const other = mkdtempSync(join(tmpdir(), 'arena-frame-again-')); writeFileSync(join(other, 'package.json'), '{"type":"module"}'); writeFileSync(join(other, 'blwp_lock_client.js'), readFileSync(join(dir, 'blwp_lock_client.js'), 'utf8')); globalThis.FRAME_DIR = other;
  try {
    const b = await s.open(SEED, {}); await b.pass();
    if (word === null) { await wait(21_000); assert.equal((globalThis.FED_RECOVERED || 0) - seen, 0, 'put off'); assert.equal((await b.ask('balance')).ok, true, 'and played on'); assert.ok(s.local.getItem(k)); return; }
    await wait(4000); assert.equal(s.fed.bal - base, 5_000_000n); assert.equal(s.local.getItem(k), null, 'its record goes'); assert.equal((globalThis.FED_RECOVERED || 0) - seen, doubt ? 1 : 0);
  } finally { globalThis.FRAME_DIR = null; }
}));

// kanban #6823: THE LOCK CLIENT IS STARTED ONCE. Its glue file as wasm-bindgen writes it: default() looks for a running instance before it loads, not after, and every call goes to the
// instance started last - a wallet opened in the one before is out of its memory
const GLUE = `let wasm; const T = globalThis.WASM_TEST;
export default async () => { if (wasm !== undefined) return wasm; T.asked += 1; await new Promise((ok) => setTimeout(ok, 40 * T.asked)); if (T.fail) { T.fail -= 1; throw new Error('Failed to fetch'); } T.starts += 1; wasm = { n: T.starts }; return wasm; };
export const LockClient = { lockAllowanceMsat: () => '0', recover: (...a) => { a[3].put('2f', 'c0'); a[3].put('31', '01020100'); return LockClient.join(...a); }, join: async () => { const mine = wasm, c = globalThis.FED_CLIENT();
  return Object.fromEntries(Object.entries(c).map(([k, f]) => [k, async (...a) => { if (mine !== wasm) throw new WebAssembly.RuntimeError('memory access out of bounds'); if (T.trap) await T.trap(k); return f(...a); }])); } };`;
const withGlue = async (work) => {
  const d = mkdtempSync(join(tmpdir(), 'arena-frame-glue-')); writeFileSync(join(d, 'package.json'), '{"type":"module"}'); writeFileSync(join(d, 'blwp_lock_client.js'), GLUE);
  globalThis.WASM_TEST = { asked: 0, starts: 0, fail: 0, trap: null }; globalThis.FRAME_DIR = d;
  try { return await work(globalThis.WASM_TEST); } finally { globalThis.FRAME_DIR = null; }
};
test('#6823 back from a paid round whose entry is closed: the frame opens its wallet and collects at once, the lock client starts once, and the payout arrives', async () => {
  const s = scene(), first = await s.open(), { mine } = await s.stake(first), base = s.fed.bal; s.settle(mine, true);
  assert.equal((await first.ask('pocket.taken', { round: s.ridHex, session: 'ab'.repeat(32) })).ok, true); s.at(10 * MIN);   // as the lobby confirms them: no notes to take back open the wallet first
  await withGlue(async (T) => {
    const b = await s.open(); await wait(400); const said = await b.ask('balance');
    assert.equal(T.starts, 1, 'one start'); assert.equal(said.ok, true, said.why); await b.pass();
    assert.deepEqual([s.fed.bal - base, s.rows()], [PAYOUT, []]);
  });
});
test('#6823 a lock client that did not load is loaded again by the next ask', async () => {
  const s = scene(); await withGlue(async (T) => { T.fail = 1; const a = await s.open(); await wait(200); assert.equal(T.starts, 0); await a.ask('balance'); await wait(300); const said = await a.ask('balance'); assert.equal(said.ok, true, said.why); assert.equal(T.starts, 1); });
});

// kanban #6823: A LOCK CLIENT THAT BROKE. `restarts` this tab's sessionStorage, which outlives the frame's reload
const TRAP = () => new WebAssembly.RuntimeError('memory access out of bounds'), STOPPED = /^Your wallet stopped and is opening again\. Nothing is paid until it is open\.$/, AGAIN = /Your wallet could not be opened\. Please reload the page\.$/;
// (the reload the frame plans for minutes later holds no test run open)
const breaking = async (work) => withGlue(async (T) => { const restarts = storageOf(), plain = globalThis.setTimeout; globalThis.sessionStorage = restarts; globalThis.setTimeout = (f, ms, ...x) => { const t = plain(f, ms, ...x); if (ms > 5 * MIN) t.unref(); return t; };
  try { return await work(T, restarts); } finally { globalThis.setTimeout = plain; PL.shutWalletStores(null); globalThis.sessionStorage = undefined; } });
const opened = async (tab) => { for (let i = 0; i < 20; i++) { const b = await tab.ask('balance'); if (b.ok) return; await wait(50); } assert.fail('the wallet never opened'); };
test('#6823 the lock client breaks: every ask open in it is answered at once, new ones are refused, the lobby is told, the frame alone loads again once, and a second break soon after loads nothing', async () => {
  const s = scene(); await breaking(async (T) => {
    const a = await s.open(); await opened(a); T.trap = () => new Promise(() => {});   // a trap: the call never answers
    const open = [a.ask('balance'), a.ask('receive', { ecash: 'notes:1:x' }), a.ask('deposit', { msat: '1000000' })]; await wait(20); assert.equal(a.reloads, 0);
    const t = realNow(); a.broke(new TypeError('a fault of the page')); await wait(80); assert.equal(a.reloads, 0, 'another error is none of this'); a.broke(TRAP()); a.broke(TRAP());
    for (const r of await Promise.all(open)) { assert.equal(r.ok, false); assert.match(r.why, /Your wallet stopped and is opening again/); }
    assert.ok(realNow() - t < 1000, 'at once'); assert.match((await a.ask('balance')).why, STOPPED); assert.match(a.told.filter((m) => m.t === 'state').at(-1).stopped, STOPPED);
    assert.throws(() => PL.walletStoreFor(s.local, new Uint8Array(32), new Uint8Array(32).fill(1)).put('aa', '01'), (e) => STOPPED.test(e.message), 'its store takes nothing more');
    await wait(200); assert.equal(a.reloads, 1); await a.pass(); assert.equal(a.reloads, 1, 'once');
    // the frame's next document: opens and answers; broken again, it stays as it is
    PL.shutWalletStores(null); T.trap = null; const b = await s.open(); assert.equal(b.told.some((m) => m.fresh === true), true); await opened(b); assert.equal((await b.ask('balance')).mainMsat, String(START));
    b.broke(TRAP()); await wait(200); assert.equal(b.reloads, 0, 'no loop'); assert.match((await b.ask('balance')).why, AGAIN);
    PL.shutWalletStores(null); s.at(11 * MIN); const c = await s.open(); await opened(c); c.broke(TRAP()); await wait(200); assert.equal(c.reloads, 1, 'much later: once more');
  });
});
test('#6823 a call that itself throws the trap is noticed too, and with no place to count the loads the frame never loads itself again', async () => {
  const s = scene(); await breaking(async (T) => {
    globalThis.sessionStorage = undefined; const a = await s.open(); await opened(a); T.trap = () => { throw TRAP(); };
    assert.match((await a.ask('balance')).why, AGAIN); await wait(200); assert.equal(a.reloads, 0);
  });
});
test('#6823 the stake asked for in the very moment: nothing is handed out, the notes that had left the store come back after the reload, once', async () => {
  const s = scene(); await breaking(async (T) => {
    const a = await s.open(); await opened(a); s.fed.sending = () => new Promise(() => {}); const asked = s.fund(a); for (let i = 0; i < 40 && s.fed.bal === START; i++) await wait(25);
    assert.equal(s.fed.bal, START - 120_000n, 'sent in the store, the answer never came'); a.broke(TRAP()); const got = await asked; assert.equal(got.ok, false); assert.equal(got.ecash, undefined); await wait(300); assert.equal(a.reloads, 1);
    s.fed.sending = null; PL.shutWalletStores(null); shift += 130_000; const b = await s.open(); await b.pass(); await wait(300); await b.pass(); assert.equal(s.fed.bal, START); await b.pass(); assert.equal(s.fed.bal, START, 'once');
  });
});
test('#6823 the frame collected by itself: a lobby that asks afterwards is told what the round paid, and before the settlement that it is open', async () => {
  const s = scene(), a = await s.open(), { mine } = await s.stake(a); s.at(6 * MIN); const early = await a.ask('collect', { contract: s.contractHex, order: 0 }); assert.deepEqual([early.ok, early.collected, early.final, early.open], [true, false, false, true], early.why);
  s.settle(mine, true); s.at(10 * MIN); const b = await s.open(); await b.pass(); assert.deepEqual(s.fed.paid, [PAYOUT]);
  const said = await b.ask('collect', { contract: s.contractHex, order: 0 }); assert.deepEqual([said.ok, said.final, said.open, said.paid.payoutMsat], [true, true, false, String(PAYOUT)], said.why); assert.deepEqual(s.fed.paid, [PAYOUT], 'and nothing is paid twice');
});
test('#6823 what the frame answers of a lost round and of one called off', async () => {
  const s = scene(), a = await s.open(); await s.stake(a); s.settle('02' + 'ac'.repeat(32), true); s.at(10 * MIN); const l = await a.ask('collect', { contract: s.contractHex, order: 0 });
  assert.deepEqual([l.ok, l.final, l.lost, l.open, l.paid], [true, true, true, false, { payoutMsat: '0', stakeMsat: '0', refundMsat: '0' }], l.why);
  const v = scene(), b = await v.open(); await v.stake(b); v.at(3 * DAY); const r = await b.ask('collect', { contract: v.contractHex, order: 0 }); assert.deepEqual([r.ok, r.collected, r.lost, r.open, r.paid.refundMsat], [true, true, false, false, String(STAKE)], r.why);
});
test('#6823 broken again within ten minutes and nobody reloads the page: the frame does it itself once the ten minutes are over', async () => {
  const s = scene(); await breaking(async (T, restarts) => {
    restarts.setItem('arena.wallet.restarted', String(Date.now() - 4 * MIN)); const a = await s.open(); await opened(a); const later = [], real = globalThis.setTimeout;
    globalThis.setTimeout = (f, ms, ...x) => { if (ms > 5 * MIN) { later.push([f, ms]); return 0; } return real(f, ms, ...x); };
    try { a.broke(TRAP()); await wait(200); assert.equal(a.reloads, 0); assert.equal(later.length, 1); assert.ok(Math.abs(later[0][1] - 6 * MIN) < 2000, String(later[0][1])); shift += 6 * MIN; later[0][0](); await wait(100); assert.equal(a.reloads, 1); assert.ok(Date.now() - Number(restarts.getItem('arena.wallet.restarted')) < 2000, 'counted'); }
    finally { globalThis.setTimeout = real; }
  });
});

// kanban #6902: A STAKE LOCKED AND THEN REFUSED BY THE SEATS, asked back by the lobby over the frame
const refusedRound = async (refuses) => {
  const { framedRefused, collectFramedRound, framedHold } = await import('../src/pocket-lobby.js'), s = scene({ named: false }); let tab = await s.open(); await s.stake(tab); s.S.refuses = refuses;
  const asks = [], base = s.fed.bal, r = { contractHex: s.contractHex, order: 0, tries: 9, nextMs: Date.now() + 10 * MIN }, pocket = { collect: (contract, order) => { asks.push(shift); return tab.ask('collect', { contract, order }); } };
  return { s, asks, base, r, use: (t) => { tab = t; }, tick: () => collectFramedRound(pocket, r, { nowMs: Date.now() }), refused: () => framedRefused(r, Number(s.contract.entryCloseMs)), said: () => { const h = framedHold(r); return h.state === 'collected' ? h.stakeMsat + h.refundMsat : null; } };
};
test('#6902 a round the seats refuse as a whole gives the stake back at once, long before its entry closes', async () => {
  const x = await refusedRound('round'); x.refused(); const got = await x.tick(); assert.equal(got.ok, true, got.why); assert.equal(got.collected, true, got.why);
  assert.deepEqual([x.s.fed.bal - x.base, x.s.fed.paid, shift], [STAKE, [STAKE], 0]); assert.equal(x.said(), STAKE, 'and said to be back at once'); await x.tick(); assert.equal(x.asks.length, 1, 'and nobody asks again');
});
test('#6902 a round still offered: asked at once and then only when the seats give an unentered lock back, two minutes after the close', async () => {
  const x = await refusedRound('entry'); x.refused(); assert.equal((await x.tick()).collected, false); assert.equal(x.s.fed.bal, x.base);
  for (let t = 15_000; t < 7 * MIN + 5000; t += 15_000) { shift = t; await x.tick(); } assert.deepEqual(x.asks, [0], 'nobody is asked in between');
  shift = 7 * MIN + 6000; const got = await x.tick(); assert.equal(got.collected, true, got.why); assert.deepEqual([x.s.fed.bal - x.base, x.s.fed.paid], [STAKE, [STAKE]]); assert.equal(x.said(), STAKE); assert.ok(x.s.S.returns <= 4 * NODES.length, `${x.s.S.returns} posts`);
});
test('#6902 the frame had taken the stake by itself before the lobby asked: said within seconds, not ten minutes later', async () => {
  const x = await refusedRound('entry'); x.refused(); await x.tick(); shift = 8 * MIN; const b = await x.s.open(); x.use(b); await b.pass(); assert.equal(x.s.fed.bal - x.base, STAKE, 'its own pass');
  await x.tick(); assert.equal(x.said(), STAKE); assert.deepEqual(x.s.fed.paid, [STAKE]);
});
test('#6902 the page: a refusal after the lock starts it, for the newest entry of the round or the one named; without a lock or a pocket nothing is asked', () => {
  const page = readFileSync(process.env.PAGE_HTML || new URL('../../../src/arena-ui/index.html', import.meta.url), 'utf8'), a = page.indexOf('    window.ARENA_STAKE_REFUSED = '); assert.ok(a > 0, 'ARENA_STAKE_REFUSED');
  const code = page.slice(a, page.indexOf('    try { window.ARENA_POCKET_FRAMED = ', a)), rid = 'ab'.repeat(32), got = [], kept = [], first = { order: 0 }, third = { order: 2 }, w = { ARENA_POCKET: {}, ARENA_POCKET_FRAMED: { [`${rid}:0`]: first, [`${rid}:2`]: third, [`${'cd'.repeat(32)}:5`]: { order: 5 } }, ARENA_POCKET_COLLECT: async () => { got.push('asked'); } };
  new Function('window', 'ARENACLIENT', 'vault', code)(w, { framedRefused: (r, close) => got.push([r, close]), markCollectRefused: (v, round, order) => kept.push(order) }, () => null);
  w.ARENA_STAKE_REFUSED(rid, 7); w.ARENA_STAKE_REFUSED(rid, 7, 0); w.ARENA_STAKE_REFUSED('ef'.repeat(32), 7); w.ARENA_POCKET = null; w.ARENA_STAKE_REFUSED(rid, 7);
  assert.deepEqual(got, [[third, 7], 'asked', [first, 7], 'asked']); assert.deepEqual(kept, [2, 0]);
  assert.match(page, /if \(window\.ARENA_STAKE_REFUSED && \(entry === 'in' \|\| \(x && entry === 'no'\)\)\) window\.ARENA_STAKE_REFUSED\(/);
});
test('#6902 the browser was closed and opened again: the record still says that the entry was refused, for that entry alone', async () => {
  const s = scene(), store = storageOf(), rec = (order) => PL.saveCollect(store, { invite: 'i', roundIdHex: s.ridHex, seed: fromHex(SEED), nodes: ['https://a'], order, framed: true, round: s.contract, stakeLock: null });
  rec(0); rec(1); PL.markCollectRefused(store, s.ridHex, 1, 7); const read = [...PL.savedCollects(store)].map((r) => [r.order, r.refusedCloseMs]).sort();
  assert.deepEqual(read, [[0, undefined], [1, 7]]);
  const page = readFileSync(process.env.PAGE_HTML || new URL('../../../src/arena-ui/index.html', import.meta.url), 'utf8'); assert.match(page, /if \(fr && !fr\.returnMs && rec\.refusedCloseMs && ARENACLIENT\.framedRefused\) ARENACLIENT\.framedRefused\(fr, rec\.refusedCloseMs\);/);
});
test('#6902 an entry that was not settled and then counts and wins: the mark is gone, also in the record a reload reads, and the winnings are waited for and named', async () => {
  const { framedRefused, collectFramedRound, framedHold } = await import('../src/pocket-lobby.js'), s = scene(), store = storageOf(), close = Number(s.contract.entryCloseMs);
  PL.saveCollect(store, { invite: 'i', roundIdHex: s.ridHex, seed: fromHex(SEED), nodes: ['https://a'], order: 0, framed: true, round: s.contract, stakeLock: null });
  PL.markCollectRefused(store, s.ridHex, 0, close); assert.equal([...PL.savedCollects(store)][0].refusedCloseMs, close); PL.markCollectRefused(store, s.ridHex, 0, 0); assert.equal([...PL.savedCollects(store)][0].refusedCloseMs, undefined);
  const r = { contractHex: 'aa', order: 0 }; framedRefused(r, close); assert.ok(r.returnMs > close); framedRefused(r, 0); assert.equal(r.returnMs, undefined);
  const answers = [{ ok: true, collected: true, creditedMsat: '100000', final: false, open: true, paid: { payoutMsat: '0', stakeMsat: '100000', refundMsat: '0' } }, { ok: true, collected: true, creditedMsat: '90000', final: true, open: false, paid: { payoutMsat: '90000', stakeMsat: '100000', refundMsat: '0' } }];
  const pocket = { collect: async () => answers.shift() }; await collectFramedRound(pocket, r, { nowMs: 1000 }); assert.equal(framedHold(r).state, 'hold', 'the winnings may follow'); await collectFramedRound(pocket, r, { nowMs: 17000 });
  const h = framedHold(r); assert.deepEqual([h.state, h.payoutMsat, h.stakeMsat], ['collected', 90000n, 100000n]);
});

// kanban #6824: THE FRAME READS A WALLET BACK THAT WAS JOINED EMPTY
test('#6824 a frame\'s wallet joined empty: read back once no round of it is open and the lobby says it is quiet, whatever old invoice records lie there; the player told meanwhile; a wallet read back before is left alone', async () => {
  const { walletStoreFor, walletSecretFor, HEAL_WORDS } = await import('../src/page-lock.js'), { inviteFederationId } = await import('../src/federations.js'), n = () => globalThis.FED_RECOVERED;
  for (const [state, due] of [['01020000', true], ['01020100', false]]) {
    const s = scene(), a = await s.open(), { mine } = await s.stake(a), fed = inviteFederationId(s.local.getItem('arena.wallet.invite')), secret = walletSecretFor(Uint8Array.from(Buffer.from(SEED, 'hex')), fed), st = walletStoreFor(s.local, fed, secret);
    st.entries(); st.put('2f', 'c0'); st.put('31', state); s.local.setItem(`arena.walletstale.${s.local.keys().find((k) => k.startsWith('arena.walletdb.')).split('.').slice(2, 4).join('.')}`, '{}');
    // an invoice record whose claim no wallet knows any more, and one of another account
    for (const [op, phrase16] of [['gone', SEED.slice(0, 16)], ['other', '77'.repeat(8)]]) s.local.setItem(`arena.deposit.pending.${toHex(fed)}.${op}`, JSON.stringify([{ atMs: Date.now() - 7200000, operation: op, msat: '1000', phrase16 }]));
    const was = n(), quiet = (yes) => a.ask('balance', { quiet: yes }); await quiet(true); await a.pass(); assert.equal(n(), was, 'its round is open'); s.settle(mine, true); s.at(10 * MIN); await a.pass(); await a.pass(); assert.deepEqual(s.rows(), []);
    let go; globalThis.FED_RESTORED = new Promise((r) => { go = r; }); await a.pass(); await quiet(false); await a.pass(); await wait(50); assert.equal(n(), was, 'not said to be quiet'); await quiet(true); await a.pass(); await wait(50); assert.equal(n(), was + (due ? 1 : 0), state);
    const hello = await a.ask('hello', {}); assert.equal(hello.restoring, due ? HEAL_WORDS : null); go(); await wait(3600); assert.equal((await a.ask('hello', {})).restoring, null); await quiet(true); await a.pass(); await wait(50); assert.equal(n(), was + (due ? 1 : 0), 'once'); globalThis.FED_RESTORED = null;
  }
});
