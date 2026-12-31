// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// WHAT A POCKET ROUND PAYS IS COLLECTED BY THE WALLET FRAME ITSELF: the stake made, the lobby's tab closed, the lobby opened again after ten minutes or three days - with
// nobody asking, the money of a won, a lost and a VOID round arrives once and the frame's row goes. The frame's own page (wallet-page.js) against stand-in seats and a
// stand-in federation that pays every contract out once.
import { afterEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { schnorr } from '@noble/curves/secp256k1.js';
import * as PL from '../src/page-lock.js';
import { identitySecretFor, playerSecretFor } from '../../arena-protocol/src/player-key.js';
import { pageCurve } from '../src/page-curve.js';
import { dealHandout, encodeHandout } from '../../arena-protocol/src/handout.js';
import { WALLET_FRAME_PROTO, sealWallet, walletFrameClient } from '../src/wallet-frame.js';
import { pocketLobby, startPocketLobby, keepPocketSeed } from '../src/pocket-lobby.js';
import { encodeRoundContract, roundId } from '../../arena-protocol/src/contracts.js';
import { toHex, fromHex, sha256 } from '../../arena-protocol/src/hash.js';
import { NETWORK_ID_TESTNET4 } from '../../arena-protocol/src/genesis-ids.js';
import { identityBoundDigest } from '../../arena-protocol/src/identity-proof.js';
import { settledListDigest } from '../../arena-protocol/src/settled-list.js';
import { refundKeyOf, lockFieldsToJson, lockFieldsFromJson } from '../../arena-protocol/src/stake-lock.js';
import { returnAskDigest } from '../../arena-protocol/src/return-ask.js';
import { inviteForGuardians } from '../../arena-node/src/invite.js';
import { pocketTicketAsk } from '../../arena-node/src/pocket-door.js';
import { openStore } from '../../arena-node/src/store.js';
import { Round } from '../../arena-node/src/round.js';
import { contractFor } from '../../arena-node/test/window-fixture.js';

const MIN = 60_000, DAY = 86_400_000, SEATS = [1, 2, 3, 4, 5, 6, 7].map((n) => { const sk = new Uint8Array(32).fill(n); return { sk, pk: schnorr.getPublicKey(sk), hex: toHex(schnorr.getPublicKey(sk)) }; });
const NODES = SEATS.map((s, i) => ({ node: s.hex, endpoint: `https://seat${i + 1}.example` })), SEAT1 = NODES[0].endpoint, LOGIN = 'https://arena-verify.github.io';
const LOCK_TX = 'cd'.repeat(32), OTHER = '08'.repeat(32), PAY_TX = 'ef'.repeat(32), SEED = '09'.repeat(32), START = 3_000_000n, STAKE = 100_000n, PAYOUT = 190_000n;
const wait = (ms) => new Promise((ok) => setTimeout(ok, ms));
// a wallet just opened first asks the relay and reads itself back; until that is through it pays nothing and names no federation. Waited for by its own word, not by a time
const whenRead = async (tab) => { for (let i = 0; i < 1000; i++) { if (!(await tab.ask('hello')).restoring) return tab; await wait(20); } return assert.fail('the wallet was never read back'); };
const storageOf = () => { const m = new Map(); return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => { m.set(k, String(v)); }, removeItem: (k) => { m.delete(k); }, key: (i) => [...m.keys()][i] ?? null, get length() { return m.size; }, keys: () => [...m.keys()] }; };
const realNow = Date.now.bind(Date); let shift = 0; Date.now = () => realNow() + shift;
// A FRAME LOOKS EVERY MINUTE FOR AS LONG AS ITS TAB IS OPEN. A frame that starts again after a move does so outside open() and pass(), on a real timer: closed with its test, as the tab
// would be. It keeps one such timer however often it starts again
const minutes = new Set(), plainEvery = globalThis.setInterval, plainClear = globalThis.clearInterval;
const realEvery = globalThis.setInterval = (f, ms, ...a) => { const t = plainEvery(f, ms, ...a); if (ms === MIN) minutes.add(t); return t; };
globalThis.clearInterval = (t) => { minutes.delete(t); plainClear(t); };
afterEach(() => { const open = minutes.size; for (const t of [...minutes]) clearInterval(t); assert.ok(open <= tabs - tabsBefore, `${open} minute timers of ${tabs - tabsBefore} tabs`); tabsBefore = tabs; });
// the relay the frame asks for a wallet's restore point (kanban #6019): it keeps none, and no test asks the real one
globalThis.WebSocket = class extends EventTarget { constructor() { super(); setTimeout(() => this.onopen && this.onopen(), 0); } close() {} send(t) { const m = JSON.parse(t); setTimeout(() => this.onmessage && this.onmessage({ data: JSON.stringify(m[0] === 'REQ' ? ['EOSE', m[1]] : ['OK', m[1].id, true, '']) }), 0); } };
const dir = mkdtempSync(join(tmpdir(), 'arena-frame-dues-'));
writeFileSync(join(dir, 'blwp_lock_client.js'), 'export const LockClient = { join: async (i, f, k, st) => { globalThis.FED_ID = f; globalThis.FED_JOINED = (globalThis.FED_JOINED || 0) + 1; if (globalThis.FED_STORE) st.put("aa", "01"); await globalThis.FED_JOINING; return globalThis.FED_CLIENT(); }, recover: async (i, f, k, st) => { globalThis.FED_ID = f; st.put("2f", "c0"); st.put("31", "00"); globalThis.FED_RECOVERED = (globalThis.FED_RECOVERED || 0) + 1; await globalThis.FED_RESTORED; return globalThis.FED_CLIENT(); }, lockAllowanceMsat: () => "0" };');
writeFileSync(join(dir, 'package.json'), '{"type":"module"}');
let tabs = 0, tabsBefore = 0;
const WK = 'ee'.repeat(32), disk = new Map();
// this browser's IndexedDB, as remember-login.js idbKv uses it
const idb = { open: (name) => { const q = {}, s = disk.get(name) || disk.set(name, new Map()).get(name); setTimeout(() => { q.result = { close() {}, transaction: () => { const t = { objectStore: () => ({ get: (k) => ({ result: s.get(k) }), put: (v, k) => { s.set(k, v); return {}; }, delete: (k) => { s.delete(k); return {}; } }) }; setTimeout(() => t.oncomplete(), 0); return t; } }; q.onsuccess(); }, 0); return q; } };

// ONE PLAYER, ONE ROUND: its seats, its federation, the frame's storage at the login origin
let seriesIndex = 3;
function scene({ named = true, network = null, series = false, openMs = 5 * MIN } = {}) {
  shift = 0; disk.clear(); globalThis.indexedDB = undefined; globalThis.FED_RESTORED = null; const t0 = Date.now(), local = storageOf();
  const contract = { ...contractFor(SEATS.map((s) => s.pk), 600000n, ['http://x']), protocolVersion: 42, stakeMsat: STAKE, entryCloseMs: BigInt(t0 + openMs), ...(network ? { networkId: network } : {}), ...(series ? { seriesId: new Uint8Array(32).fill(0x33), roundIndex: seriesIndex += 1 } : {}) };
  const rid = roundId(contract), ridHex = toHex(rid), contractHex = toHex(encodeRoundContract(contract)), bytes = encodeRoundContract(contract);
  const fed = { bal: START, held: new Map(), paid: [], notes: new Map(), sends: new Map(), taken: new Set() }, block = () => 1000 + Math.floor((Date.now() - t0) / (10 * MIN)), S = { settled: null, lock: null, locks: [], asks: [], asked: 0 };
  // the ask of the key the lock goes back to, as every seat checks it (forfeit.js)
  const signed = (l, sig) => { const [txid, outIdx] = l.outpoint.split(':'), fields = lockFieldsFromJson(l.fields); try { return schnorr.verify(fromHex(sig), returnAskDigest({ networkId: contract.networkId, roundId: rid, lockId: fromHex(l.entryId), outpoint: { txid: fromHex(txid), outIdx: BigInt(outIdx) }, fields }), fields.refundPk.slice(1)); } catch { return false; } };
  const stored = (tx, i) => { if (fed.down) throw new Error('no guardian answered'); const h = fed.held.get(`${tx}:${i}`); return h ? { contract_id: h.id, blocks_left: Math.max(0, h.until - block()) } : null; };
  globalThis.FED_CLIENT = () => ({
    async balanceMsat() { if (fed.mute) throw new Error("no guardian answered"); return String(fed.bal); }, async withdrawableMsat() { if (fed.silent) { fed.asked = (fed.asked || 0) + 1; return new Promise(() => {}); } return String(fed.stuck ? 0 : fed.bal); }, async issuingDetail() { return '[]'; },
    async sendEcash(m, intent) { const ecash = `notes:${m}:${fed.sends.size}`; fed.bal -= BigInt(m); fed.notes.set(ecash, BigInt(m)); fed.sends.set(intent, ecash); if (fed.sending) await fed.sending(); return JSON.stringify({ ecash }); },
    async sentEcash(intent) { return JSON.stringify(fed.sends.has(intent) ? { ecash: fed.sends.get(intent) } : null); },
    async awaitReceive(op) { return fed.word ? fed.word(op) : 'Expired'; },
    async receiveEcash(e) { const mine = fed.apart ? (this.took ||= new Set()) : fed.taken;   // `apart`: each frame a client of its own, as in two tabs - only the one that sent the notes in knows it
      if (mine.has(e)) return '{"state":"AlreadyReceived"}'; mine.add(e); if (fed.receiving) await fed.receiving(); if (!fed.notes.has(e)) return '{"state":"Rejected"}'; fed.bal += fed.notes.get(e); fed.notes.delete(e); return '{"state":"Success"}'; },
    async lockStatus(tx, i) { return JSON.stringify({ block_count: block(), stored: stored(tx, i) }); },
    async redeem(tx, i, fields, contractId) { const before = String(fed.bal), h = fed.held.get(`${tx}:${i}`); if (!h) return JSON.stringify({ forfeit_verifies: true, accepted: false, error: 'not held' });
      fed.held.delete(`${tx}:${i}`); fed.bal += h.msat; fed.paid.push(h.msat); return JSON.stringify({ forfeit_verifies: true, accepted: true, amount_msat: Number(h.msat), balance_before: before, balance_after: String(fed.bal), stored_after: null }); },
    async refund(tx, i, fields) { if (fed.first) { fed.first = false; fed.held.delete(`${tx}:${i}`); }   // another device's redeem is in just before this one's
      const was = stored(tx, i), before = String(fed.bal); await wait(5); const now = stored(tx, i);
      if (!now || now.blocks_left > 0) return JSON.stringify({ accepted: false, stored_before: now, error: 'not held' });
      const { msat } = fed.held.get(`${tx}:${i}`); fed.held.delete(`${tx}:${i}`); fed.bal += msat; fed.paid.push(msat); return JSON.stringify({ accepted: true, txid: 'aa'.repeat(32), stored_before: was, balance_before: before, balance_after: String(fed.bal) }); } });
  const more = new Map(), also = (c) => more.set(toHex(roundId(c)), encodeRoundContract(c));   // further rounds of the same seats
  const doors = SEATS.map((s) => { const r = new Round(openStore(':memory:'), () => Date.now()); Object.defineProperty(r, 'pubkey', { value: s.pk }); r.get = (x) => (toHex(x) === ridHex ? { contract: bytes } : more.has(toHex(x)) ? { contract: more.get(toHex(x)) } : null); return r; });
  const json = (status, b) => new Response(JSON.stringify(b), { status });
  globalThis.fetch = async (url, init) => {
    const u = new URL(String(url)), i = NODES.findIndex((n) => n.endpoint === u.origin); S.asked += 1; if (i < 0 || S.down || (S.off && S.off.includes(i))) throw new TypeError('Failed to fetch');
    if (u.pathname === '/pocket-ticket') { if (S.slow) { shift += S.slow; S.slow = 0; } const got = pocketTicketAsk(JSON.parse(init.body), { round: doors[i], censusFor: () => ({ ok: true, entries: [{ pubkey: SEATS[0].pk, bondSats: 5000n }] }), sign: (d) => schnorr.sign(d, SEATS[i].sk) }); return json(got.status, got.body); }
    if (u.pathname === '/lock-settlement') return json(200, S.settled ? { state: 'ACCEPTED', txid: PAY_TX, moved: { payouts: S.settled } } : { state: 'NONE' });
    // a round whose seats took no entry (`S.refuses`: 'round', refused as a whole, or 'entry', still offered): server.js POST /refused-lock and its forfeit
    if (S.refuses) { const back = S.refuses === 'round' || Date.now() >= t0 + 5 * MIN + 120000;
      if (u.pathname === '/refused-lock') { S.returns = (S.returns || 0) + 1; if (!back) return json(409, 'its entries are not closed long enough'); const at = JSON.parse(init.body).outpoint; for (const l of S.locks) if (l.outpoint === at) (S.kept = S.kept || new Set()).add(l); return json(201, 'kept for its return'); }
      if (u.pathname === '/stake-lock') return json(200, [...S.kept || []]);
      if (u.pathname === '/forfeit') { const l = [...S.kept || []].find((x) => x.entryId === u.searchParams.get('entry')); S.asks.push(!!u.searchParams.get('sig')); if (S.counted) return json(409, 'that lock stakes an entry'); if (!l || !signed(l, u.searchParams.get('sig'))) return json(403, 'no ask of its player'); }
      if (u.pathname === '/forfeit') return json(200, { signature: toHex(schnorr.sign(fromHex('c0'.repeat(32)), SEATS[1].sk)), contractId: 'c0'.repeat(32), claimPk: toHex(Uint8Array.from([2, ...SEATS[1].pk])) }); }
    // the seats' signed list of what is over, and the rounds themselves (kanban #6892)
    if (u.pathname === '/settled') { S.listed = (S.listed || 0) + 1; const since = u.searchParams.get('since'), rounds = S.lock ? [{ id: ridHex, state: S.settled ? 'ACCEPTED' : 'NONE', madeMs: String(t0 + 6 * MIN), payouts: (S.settled || []).map((x) => x.pk), refunds: [S.lock.fields.refundPk] }] : [];
      return json(200, { node: NODES[i].node, since, rounds, sig: toHex(schnorr.sign(settledListDigest({ node: NODES[i].node, since, rounds }), SEATS[i].sk)) }); }
    if (u.pathname === '/round') return u.searchParams.get('id') === ridHex ? new Response(bytes) : json(404, 'no');
    if (u.pathname === '/forfeit' && S.handed) return json(200, { signature: toHex(schnorr.sign(fromHex(S.lock.contractId), SEATS[1].sk)), contractId: S.lock.contractId, claimPk: SEATS[1].hex, kept: true });
    if (u.pathname === '/stake-lock' && S.busy) return json(503, 'busy');
    if (u.pathname === '/stake-lock') return json(200, named && S.lock ? [S.lock] : []);
    return json(u.pathname === '/forfeit' ? 409 : 404, 'no');
  };
  // the lobby at SEAT1 opened: the wallet frame loaded in it and paired
  // `handed`: as after a hand-over, which left { seed, key } sealed at the node (the wallet key in the cookie unless `blocked`); else paired by the login page's message
  const open = async (seed = SEED, handed = null, nodes = NODES, disk = local) => {
    const heard = [], told = [], waiting = new Map(), tab = { passes: [], reloads: 0 };
    globalThis.localStorage = disk; globalThis.document = { cookie: handed && !handed.blocked ? `arena_wk=${WK}` : '', referrer: '', addEventListener() {} };
    globalThis.location = { origin: LOGIN, hostname: 'localhost' /* its federation is on no list, as a devnet's (kanban #7351) */, href: pathToFileURL(join(globalThis.FRAME_DIR || dir, 'wallet.html')).href, ancestorOrigins: [SEAT1], reload: () => { tab.reloads += 1; } };
    const invite = S.names || inviteForGuardians(contract.federationId, [{ peer: 0, url: 'wss://guardian.example' }]), sealed = handed ? await sealWallet(handed.key || WK, { seed, nwc: null, nodes: NODES, federation: invite, before: handed.before, elsewhere: handed.elsewhere, made: handed.made }) : null;
    const parent = { postMessage: (m) => { told.push(m); if (handed && m.wantsSealed) setTimeout(() => { for (const f of heard) f({ origin: SEAT1, source: parent, data: { proto: WALLET_FRAME_PROTO, t: 'sealed', sealed, login: `${LOGIN}/verify.html` } }); }, handed.after || 0); if (waiting.has(m.id)) waiting.get(m.id)(m); } };
    globalThis.window = { parent, top: {}, addEventListener: (n, f) => { if (n === 'message') heard.push(f); else if (n === 'error') tab.broke = (error) => f({ error }); } };
    { const w = globalThis.window; tab.here = () => { globalThis.window = w; globalThis.localStorage = disk; return tab; }; }   // this tab's page again, after another one was opened
    globalThis.setInterval = (f, ms, ...a) => { if (ms === 60000) { tab.passes.push(f); return 0; } return realEvery(f, ms, ...a); };
    const page = await import(`../src/wallet-page.js?tab=${++tabs}`); page.useFrameHooks({ inviteFor: (c) => globalThis.FRAME_INVITE(c), committeeOf: async () => (await globalThis.COMMITTEE_WAITS, { ok: true, seats: NODES.map((n) => ({ pubkey: n.node, endpoint: n.endpoint })) }) });
    await wait(20);
    tab.pair = async () => { for (const f of heard) await f({ origin: LOGIN, source: {}, data: { proto: WALLET_FRAME_PROTO, t: 'paired', seed, nwc: null, nodes, federation: invite } }); };
    if (!handed) await tab.pair();
    let n = 0; tab.ask = (name, args) => new Promise((ok) => { const id = `q${tabs}-${++n}`; waiting.set(id, ok); for (const f of heard) f({ origin: SEAT1, source: parent, data: { proto: WALLET_FRAME_PROTO, id, ask: name, args } }); });
    // the lobby's side over the same frame, as the page makes it (pocket-lobby.js)
    tab.client = (longMs = 3000) => { let on; const frame = { postMessage: (m) => { waiting.set(m.id, (d) => on({ source: frame, origin: LOGIN, data: d })); for (const f of heard) f({ origin: SEAT1, source: parent, data: m }); } };
      return walletFrameClient(frame, `${LOGIN}/x`, { listen: (f) => { on = f; }, ms: Math.min(2000, longMs), longMs }); };
    tab.lobby = (longMs) => pocketLobby({ client: tab.client(longMs), sessionSeedHex: '05'.repeat(32), curve: pageCurve, verify: pageCurve.verify });
    // the pairing popup's message, as verify-pocket.js pairOpener sends it: the seed and the wallet key, no time of creation
    const caught = globalThis.setInterval;
    tab.popup = async (of = seed) => { globalThis.setInterval = caught; for (const f of heard) await f({ origin: LOGIN, source: {}, data: { proto: WALLET_FRAME_PROTO, t: 'paired', seed: of, nwc: null, nodes, federation: invite, walletKey: WK } }); await wait(250); globalThis.setInterval = realEvery; };
    tab.told = told; tab.pass = async () => { const n = tab.passes.length, was = globalThis.setInterval; globalThis.setInterval = caught; for (const f of [...tab.passes]) f(); await wait(250); globalThis.setInterval = was; if (tab.passes.length > n) tab.passes.splice(0, n); };   // a frame that started again in it (#7202) runs its new pass from here on
    // a frame that starts again in an ask (a move) has its new pass caught too: tab.pass drives that one, not the old
    const asked = tab.ask; tab.ask = async (name, args) => { const n = tab.passes.length, mine = globalThis.setInterval === realEvery; if (mine) globalThis.setInterval = caught; try { return await asked(name, args); } finally { if (mine && globalThis.setInterval === caught) globalThis.setInterval = realEvery; if (tab.passes.length > n) tab.passes.splice(0, n); } };
    if (handed && handed.now) return tab;   // its passes are still caught here
    await wait(250); globalThis.setInterval = realEvery; return tab;
  };
  const rows = () => local.keys().filter((k) => k.includes(ridHex));
  // the paid entry, as the lobby makes it: the pocket funded, its lock made under the frame's key and handed over
  const stake = async (tab, hand = true, feeMsat = 0n) => {
    await whenRead(tab); const got = await tab.ask('pocket.fund', { contract: contractHex, needMsat: '120000', session: 'ab'.repeat(32), order: 0 }); assert.equal(got.ok, true, got.why); fed.notes.delete(got.ecash);   // the lobby's from here on
    const pk = fromHex(got.player), refundPk = refundKeyOf(pk), nine = new Uint8Array(32).fill(9), dealt = await dealHandout({ preimage: nine, signerNodes: contract.nodes, roundId: rid, playerPubkey: pk, ephemeralSecret: nine, ephemeralPubkey: pageCurve.pointX(nine), coefficients: [5n, 6n, 7n, 8n], needed: 5, curve: pageCurve });
    const lock = { outpoint: { txid: fromHex(LOCK_TX), outIdx: 0n }, fields: { paymentImage: { kind: 'point', bytes: dealt.handout.commitments[0] }, amountMsat: STAKE, claimPk: Uint8Array.from([2, ...SEATS[1].pk]), refundPk, expiration: block() + 144 } };
    if (feeMsat) { lock.feeLock = { preimage: nine, outpoint: { txid: fromHex(LOCK_TX), outIdx: 1n }, fields: { ...lock.fields, amountMsat: feeMsat } }; fed.held.set(`${LOCK_TX}:1`, { id: 'c1'.repeat(32), msat: feeMsat, until: block() + 144 }); }
    fed.held.set(`${LOCK_TX}:0`, { id: 'c0'.repeat(32), msat: STAKE, until: block() + 144 });
    S.lock = { entryId: 'ee'.repeat(32), outpoint: `${LOCK_TX}:0`, fields: lockFieldsToJson(lock.fields), contractId: 'c0'.repeat(32), refused: true };
    S.locks = [S.lock];
    if (S.fee) {   // its fee lock beside it
      const preimage = nine; lock.feeLock = { preimage, outpoint: { txid: fromHex(LOCK_TX), outIdx: 1n }, fields: { ...lock.fields, paymentImage: { kind: 'hash', bytes: sha256(preimage) }, amountMsat: S.fee } };
      fed.held.set(`${LOCK_TX}:1`, { id: 'c0'.repeat(32), msat: S.fee, until: block() + 144 }); S.locks.push({ entryId: 'fe'.repeat(32), outpoint: `${LOCK_TX}:1`, fields: lockFieldsToJson(lock.feeLock.fields), contractId: 'c0'.repeat(32), refused: true });
    }
    const vault = storageOf(); PL.saveLock(vault, { roundId: rid, playerPubkey: pk, stake: { preimage: nine, body: encodeHandout(dealt.handout) }, lock });
    const raw = PL.savedLockRaw ? PL.savedLockRaw(vault, { roundId: rid, playerPubkey: pk }) : null;
    self.vault = vault; self.refundPk = refundPk;
    return { mine: toHex(refundPk), raw, vault, handed: hand && await tab.ask('pocket.lock', { contract: contractHex, order: 0, lock: raw }) };
  };
  const settle = (to, paid) => { fed.held.delete(`${LOCK_TX}:0`); S.settled = [{ kind: 'qualifier', pk: to, msat: String(PAYOUT) }]; if (paid) fed.held.set(`${PAY_TX}:0`, { id: 'd0'.repeat(32), msat: PAYOUT, until: 0 }); };
  const fundArgs = (confirms) => ({ contract: contractHex, needMsat: '120000', session: 'ab'.repeat(32), order: 0, confirms });
  const fund = (tab, confirms = true) => fundWhenRead(tab, fundArgs(confirms)), fundOnce = (tab) => tab.ask('pocket.fund', fundArgs(true));   // `fundOnce`: the first answer, also while the wallet is read back
  const self = { also, contract, fund, fundOnce, ridHex, fed, S, open, stake, settle, rows, local, contractHex, at: (ms) => { shift = ms; } };
  return self;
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
  const s = scene(); let restored; globalThis.FED_RESTORED = new Promise((ok) => { restored = ok; }); const a = await s.open(), t = realNow(), no = await s.fundOnce(a);
  assert.equal(no.ok, false); assert.match(no.why, /being restored on this device/); assert.ok(realNow() - t < 1000); restored(); await wait(100);
  s.S.slow = 70_000; const slow = await s.fund(a); assert.equal(slow.ok, false); assert.match(slow.why, /too long.*nothing was paid/); assert.equal(s.fed.bal, START); assert.equal(s.fed.sends.size, 0);
  const ok = await s.fund(a); assert.equal(ok.ok, true, ok.why);
});

// kanban #7202: the time and the entry's close are looked at again after the wait for the ticket's lock, which a take-back of an earlier send holds as long as its wallet call takes
for (const [name, openMs, held] of [['the lobby gave up', 5 * MIN, 70_000], ["the round's entry closed", 150_000, 30_000]]) test(`#7202 a stake waits for the take-back of the same ticket until ${name}: it is not sent`, async () => {
  const s = scene({ openMs }), a = await s.open(); s.fed.sending = async () => { throw new Error('stalled'); }; assert.equal((await s.fund(a)).ok, false); s.fed.sending = null;
  let release, holds; const stalled = new Promise((ok) => { release = ok; }), held1 = new Promise((ok) => { holds = ok; }); s.fed.receiving = () => { holds(); return stalled; };
  shift += 130_000; await a.pass(); await held1;   // the take-back holds the ticket's lock
  let got = null; const asked = s.fund(a).then((r) => { got = r; return r; });
  while (!got && !(await navigator.locks.query()).pending.some((l) => l.name.startsWith('arena-pocket-ticket-'))) await wait(20);
  assert.equal(got, null, 'the second ask waits for that lock');
  shift += held; s.fed.receiving = null; release(); const no = await asked;
  assert.equal(s.fed.sends.size, 1, 'sendEcash was not called again'); assert.equal(no.ok, false); assert.match(no.why, /too long.*nothing was paid/); assert.equal(s.fed.bal, START, 'the first notes are back');
  if (openMs > 150_000) { const again = await s.fund(a); assert.equal(again.ok, true, again.why); }   // the refusal left the ledger's ticket free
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
test('#5841 the answer comes after the lobby gave up: handed back at once, not after minutes; paid back once; the round is funded again, and that stake is not taken back', async () => {
  const s = scene(), a = await s.open(), lobby = a.lobby(400); s.fed.sending = () => wait(700); assert.equal((await lobby.fund({ contractHex: s.contractHex, needMsat: 120000n, receive: take(s) })).ok, false);
  await wait(600); assert.equal(s.fed.bal, START, 'no minute went by, and no pass of the frame'); assert.ok(!s.local.keys().some((k) => k.startsWith('arena.wallet.sent.')), 'nothing is left to be taken back');
  s.fed.sending = null; const again = await lobby.fund({ contractHex: s.contractHex, needMsat: 120000n, receive: take(s) }); assert.equal(again.ok, true, again.why); await wait(50); assert.equal(s.fed.bal, START - 120_000n);
  shift += 130_000; await a.pass(); await a.pass(); assert.equal(s.fed.bal, START - 120_000n);
});
test('#5841 the frame took the notes back by itself first, and the late answer is handed back behind it: once', async () => {
  const s = scene(), a = await s.open(), got = await s.fund(a); shift += 130_000; await a.pass(); assert.equal(s.fed.bal, START);
  const r = await a.ask('pocket.return', { round: s.ridHex, ecash: got.ecash, session: 'ab'.repeat(32) }); assert.equal(r.ok, true, r.why); assert.equal(s.fed.bal, START); assert.equal((await s.fund(a)).ok, true);
});
for (const tabs of [1, 2]) test(`#5841 handed back and taken back in the same moment, ${tabs === 1 ? 'in one frame' : 'in two tabs'}: the sats once, no reading back in full, the round funded again, and the new stake keeps its way back`, async () => {
  const s = scene(), a = await s.open(), got = await s.fund(a), b = tabs === 1 ? a : await s.open(), n = globalThis.FED_RECOVERED; s.fed.apart = true; s.fed.receiving = () => wait(60); shift += 130_000;
  const back = (t) => t.ask('pocket.return', { round: s.ridHex, ecash: got.ecash, session: 'ab'.repeat(32) }), [r] = await Promise.all([back(a.here()), b.pass()]); assert.equal(r.ok, true, r.why); await wait(100);
  assert.equal(s.fed.bal, START); assert.equal(globalThis.FED_RECOVERED, n, 'nothing is read back'); assert.equal((await a.ask('hello')).restoring, null);
  s.fed.receiving = null; const again = await s.fund(a); assert.equal(again.ok, true, again.why); const kept = () => s.local.keys().filter((k) => k.startsWith('arena.wallet.sent.')).map((k) => s.local.getItem(k)).join(); assert.ok(kept().includes(again.ecash));
  await back(b.here()); a.here(); assert.ok(kept().includes(again.ecash), 'the old notes a second time touch nothing of the new stake'); if (tabs === 1) assert.equal((await a.ask('pockets')).pockets[0].state, 'funded', 'nor its pocket'); assert.equal(globalThis.FED_RECOVERED, n); shift += 130_000; await a.pass(); assert.equal(s.fed.bal, START, 'and nobody took the new notes: they come back too');
});
test('#5841 the frame was loaded again after it had funded, and only then the late answer is handed back: taken, once, and the round is free', async () => {
  const s = scene(), got = await s.fund(await s.open()), b = await s.open(), r = await b.ask('pocket.return', { round: s.ridHex, ecash: got.ecash, session: 'ab'.repeat(32) }); assert.equal(r.ok, true, r.why); assert.equal(s.fed.bal, START);
  shift += 130_000; await b.pass(); assert.equal(s.fed.bal, START); assert.equal((await s.fund(b)).ok, true);
});
test('#5414 funded in time: the lobby confirms the notes, and they are never taken back', async () => {
  const s = scene(), a = await s.open(), r = await a.lobby().fund({ contractHex: s.contractHex, needMsat: 120000n, receive: take(s) }); assert.equal(r.ok, true, r.why); await wait(50);
  assert.ok(!s.local.keys().some((k) => k.startsWith('arena.wallet.sent.'))); shift += 130_000; await a.pass(); assert.equal(s.fed.bal, START - 120_000n);
});
test('#6972 the lobby\'s "I have the notes" is lost: said again until the frame has answered, so nothing is taken back and nothing read back; an answer ends it', async () => {
  const s = scene(), a = await s.open(), n = globalThis.FED_RECOVERED, client = a.client(), real = client.taken, pauses = []; let asked = 0;
  client.taken = (...x) => { asked += 1; return asked === 1 ? Promise.resolve({ ok: false, why: 'the wallet did not answer' }) : asked === 2 ? Promise.reject(new Error('gone')) : real(...x); };
  const lobby = pocketLobby({ client, sessionSeedHex: '05'.repeat(32), curve: pageCurve, verify: pageCurve.verify, sleep: async (ms) => { pauses.push(ms); } });
  const r = await lobby.fund({ contractHex: s.contractHex, needMsat: 120000n, receive: take(s) }); assert.equal(r.ok, true, r.why); await wait(100); assert.deepEqual([asked, pauses], [3, [2000, 5000]]);
  assert.ok(!s.local.keys().some((k) => k.startsWith('arena.wallet.sent.'))); shift += 130_000; await a.pass(); assert.equal(s.fed.bal, START - 120_000n); assert.equal(globalThis.FED_RECOVERED, n); assert.equal((await a.ask('hello')).restoring, null);
});
test('#6972 a frame that never answers is not asked for ever, one that knows no such ask is asked once', async () => {
  for (const [why, times] of [['the wallet did not answer: it was loaded again', 6], ['no such ask: pocket.taken', 1]]) { const s = scene(), a = await s.open(), client = a.client(); let asked = 0; client.taken = async () => { asked += 1; return { ok: false, why }; };
    assert.equal((await pocketLobby({ client, sessionSeedHex: '05'.repeat(32), curve: pageCurve, verify: pageCurve.verify, sleep: async () => {} }).fund({ contractHex: s.contractHex, needMsat: 120000n, receive: take(s) })).ok, true); await wait(50); assert.equal(asked, times); }
  const late = scene(), b = await late.open(), client = b.client(); let asked = 0; client.taken = async () => { asked += 1; shift += 70_000; return { ok: false, why: 'the wallet did not answer' }; };
  assert.equal((await pocketLobby({ client, sessionSeedHex: '05'.repeat(32), curve: pageCurve, verify: pageCurve.verify, sleep: async () => {} }).fund({ contractHex: late.contractHex, needMsat: 120000n, receive: take(late) })).ok, true); await wait(50); assert.equal(asked, 2, 'not after the frame\'s own two minutes');
});
test('#5414 notes already spent at another node: not funded, the player is told, the wallet is read back once and pays nothing meanwhile, and no second pocket goes out for the round', async () => {
  const s = scene(), a = await s.open(), n = globalThis.FED_RECOVERED; s.fed.sending = async () => { s.fed.notes.clear(); };
  const r = await a.lobby().fund({ contractHex: s.contractHex, needMsat: 120000n, receive: take(s) }); s.fed.sending = null;
  assert.equal(r.ok, false); assert.match(r.why, /used elsewhere and is being restored here now: nothing was staked/); assert.ok(r.why.length <= 140);
  assert.match((await s.fundOnce(a)).why, /being restored/); await wait(3600); assert.equal(globalThis.FED_RECOVERED, n + 1, 'read back once');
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
  const run = new Function('hex', `${take}; return { made: (at) => { newWalletMs = at; seedMade = 'w'; }, take: () => takeNewWallet('w') };`)(String); assert.deepEqual(run.take(), {}); run.made(Date.now()); assert.ok(Math.abs(run.take().made - Date.now()) < 1000); assert.deepEqual(run.take(), {}, 'a second node gets none');
  run.made(Date.now() - 16 * MIN); assert.deepEqual(run.take(), {}); run.made(Date.now() + 5 * MIN); assert.deepEqual(run.take(), {});
  assert.equal((src.match(/newWalletMs = madeMs/g) || []).length, 2); assert.match(src, /if \(!made\.seed\) \{ newWalletMs = madeMs; seedMade = w\.seed; \}/); assert.match(src, /if \(!\(seedMade && hex\(seedMade\) === hex\(s\)\)\) newWalletMs = 0;/);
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
  const said = await b.ask('collect', { contract: s.contractHex, order: 0 }); assert.deepEqual([said.ok, said.final, said.open, said.paid.payoutMsat, said.payoutTaken], [true, true, false, String(PAYOUT), true], said.why);   // payoutTaken: in this wallet, not only owed (kanban #7436) assert.deepEqual(s.fed.paid, [PAYOUT], 'and nothing is paid twice');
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
const refusedRound = async (refuses, fee = null) => {
  const { framedRefused, collectFramedRound, framedHold } = await import('../src/pocket-lobby.js'), s = scene({ named: false }); s.S.fee = fee; let tab = await s.open(); await s.stake(tab); s.S.refuses = refuses;
  const asks = [], base = s.fed.bal, r = { contractHex: s.contractHex, order: 0, tries: 9, nextMs: Date.now() + 10 * MIN }, pocket = { collect: (contract, order, over) => { asks.push(shift); return tab.ask('collect', { contract, order, ...(over ? { over } : {}) }); } };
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
// a stake lock as a collect record keeps it: a refusal is noted on the lock it was said of (kanban #7814)
const lockNo = (n) => { const key = new Uint8Array(33).fill(2); return { outpoint: { txid: new Uint8Array(32).fill(n), outIdx: 0n }, fields: { paymentImage: { kind: 'point', bytes: key }, amountMsat: 1n, claimPk: key, refundPk: key, expiration: 1 } }; }, lockAt = (n) => ({ at: `${toHex(new Uint8Array(32).fill(n))}:0` });
test('#6902 the browser was closed and opened again: the record still says that the entry was refused, for that entry alone', async () => {
  const s = scene(), store = storageOf(), rec = (order) => PL.saveCollect(store, { invite: 'i', roundIdHex: s.ridHex, seed: fromHex(SEED), nodes: ['https://a'], order, framed: true, round: s.contract, stakeLock: lockNo(order + 1) });
  rec(0); rec(1); PL.markCollectRefused(store, s.ridHex, 1, 7, lockAt(2)); const read = [...PL.savedCollects(store)].map((r) => [r.order, r.refusedCloseMs]).sort();
  assert.deepEqual(read, [[0, undefined], [1, 7]]);
  const page = readFileSync(process.env.PAGE_HTML || new URL('../../../src/arena-ui/index.html', import.meta.url), 'utf8'); assert.match(page, /if \(fr && !fr\.returnMs && rec\.refusedCloseMs && \(!fr\.lockAt \|\| fr\.lockAt === rec\.lockAt\) && ARENACLIENT\.framedRefused\) ARENACLIENT\.framedRefused\(fr, rec\.refusedCloseMs\);/);
});
test('#6902 an entry that was not settled and then counts and wins: the mark is gone, also in the record a reload reads, and the winnings are waited for and named', async () => {
  const { framedRefused, collectFramedRound, framedHold } = await import('../src/pocket-lobby.js'), s = scene(), store = storageOf(), close = Number(s.contract.entryCloseMs);
  PL.saveCollect(store, { invite: 'i', roundIdHex: s.ridHex, seed: fromHex(SEED), nodes: ['https://a'], order: 0, framed: true, round: s.contract, stakeLock: lockNo(1) });
  PL.markCollectRefused(store, s.ridHex, 0, close, lockAt(1)); assert.equal([...PL.savedCollects(store)][0].refusedCloseMs, close); PL.markCollectRefused(store, s.ridHex, 0, 0, lockAt(1)); assert.equal([...PL.savedCollects(store)][0].refusedCloseMs, undefined);
  const r = { contractHex: 'aa', order: 0 }; framedRefused(r, close); assert.ok(r.returnMs > close); framedRefused(r, 0); assert.equal(r.returnMs, undefined);
  const answers = [{ ok: true, collected: true, creditedMsat: '100000', final: false, open: true, paid: { payoutMsat: '0', stakeMsat: '100000', refundMsat: '0' } }, { ok: true, collected: true, creditedMsat: '90000', final: true, open: false, paid: { payoutMsat: '90000', stakeMsat: '100000', refundMsat: '0' } }];
  const pocket = { collect: async () => answers.shift() }; await collectFramedRound(pocket, r, { nowMs: 1000 }); assert.equal(framedHold(r).state, 'hold', 'the winnings may follow'); await collectFramedRound(pocket, r, { nowMs: 17000 });
  const h = framedHold(r); assert.deepEqual([h.state, h.payoutMsat, h.stakeMsat], ['collected', 90000n, 100000n]);
});

// kanban #7819: A REFUSED LOCK COMES BACK ONLY ON ITS PLAYER'S SIGNATURE. The key is the frame's, the join is the lobby's: the frame signs before the close on the lobby's word alone
test('#7819 a refused entry\'s stake and fee come back at once: the frame signs both, the node\'s page none', async () => {
  const x = await refusedRound('round', 2000n), { s } = x; x.refused(); const got = await x.tick(); assert.equal(got.ok, true, got.why);
  assert.deepEqual([s.fed.bal - x.base, [...s.fed.paid].sort(), shift], [STAKE + 2000n, [STAKE, 2000n].sort(), 0], got.why); assert.ok(s.S.asks.length > 0 && s.S.asks.every(Boolean), 'an ask went out unsigned');
  // the lobby's own look of that round: its seed is the session's, so it finds no lock of its own and signs nothing
  const y = await refusedRound('round', 2000n), rid = roundId(y.s.contract); y.s.S.kept = new Set(y.s.S.locks);
  const look = await PL.lookOwed({ round: { ...y.s.contract, id: rid }, roundId: rid, seed: fromHex('05'.repeat(32)), curve: pageCurve, nodes: NODES.map((n) => n.endpoint), storage: y.s.vault, client: globalThis.FED_CLIENT() });
  assert.equal(look.owedMsat, 0n); assert.deepEqual(y.s.S.asks, []);
});
test('#7819 without the lobby\'s word the frame signs nothing before the close, also when the lock is already kept as refused; afterwards it collects alone', async () => {
  const { s, base } = await refusedRound('round', 2000n); s.S.kept = new Set(s.S.locks); const a = await s.open();
  const early = await a.ask('collect', { contract: s.contractHex, order: 0 }); assert.equal(early.ok, true, early.why); await a.pass();
  assert.deepEqual([s.fed.bal - base, s.S.asks], [0n, []]);
  s.at(6 * MIN); const b = await s.open(); await b.pass(); await b.pass(); assert.equal(s.fed.bal - base, STAKE + 2000n); assert.ok(s.S.asks.every(Boolean));
});
test('#7819 the lobby\'s word costs a player at most the round: for an entry that counts nothing goes back and its payout arrives, and a lock the frame does not keep is not signed for', async () => {
  const x = await refusedRound('round'), { s } = x; s.S.kept = new Set(s.S.locks); s.S.counted = true; x.refused(); const got = await x.tick(); assert.deepEqual([got.ok, got.collected, s.fed.bal - x.base], [true, false, 0n], got.why);
  s.S.refuses = null; s.settle(toHex(s.refundPk), true); s.at(10 * MIN); await (await s.open()).pass(); assert.deepEqual(s.fed.paid, [PAYOUT]);
  const y = await refusedRound('round'), twin = { ...y.s.S.lock, entryId: 'aa'.repeat(32), outpoint: `${'ab'.repeat(32)}:0` }, other = { ...y.s.S.lock, entryId: 'ab'.repeat(32), fields: { ...y.s.S.lock.fields, expiration: y.s.S.lock.fields.expiration + 1 } };
  for (const l of [twin, other]) { y.s.S.kept = new Set([l]); y.s.S.locks = []; y.refused(); y.r.nextMs = 0; await y.tick(); assert.deepEqual([y.s.S.asks, y.s.fed.bal - y.base], [[], 0n], l.outpoint); }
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

const roundKeyOf = (s) => pageCurve.pointX(playerSecretFor(fromHex(SEED), fromHex(s.ridHex), 0));
// kanban #6892: THE FOUR STAKES OF THE STARVED ROUNDS (devnet 2026-12-22): 90,000 msat and their 10,000 msat fee lock, no settlement ever, no forfeit signed, the tab closed
const FEE = 10_000n;
test('#6892 called off, the tab closed after the stake: the frame says what comes back and at which block; at the expiry the stake and its fee lock are back, once', async () => {
  const s = scene(), a = await s.open(); await s.stake(a, true, FEE); const base = s.fed.bal; s.at(30 * MIN); const b = await s.open(), early = await b.ask('collect', { contract: s.contractHex, order: 0 });
  assert.deepEqual([early.ok, early.collected, early.open, early.back], [true, false, true, { msat: String(STAKE + FEE), block: 1144, now: 1003, blockSecs: 600 }], early.why); assert.equal(s.fed.bal, base);
  s.at(23 * 60 * MIN); const late = await (await s.open()).ask('collect', { contract: s.contractHex, order: 0 }); assert.deepEqual([late.back.block, late.back.now, late.back.blockSecs], [1144, 1138, 600]); assert.equal(s.fed.bal, base, 'not a block too early');
  s.at(25 * 60 * MIN); const c = await s.open(); await c.pass(); await wait(300); await c.pass(); assert.deepEqual([s.fed.bal - base, [...s.fed.paid].sort()], [STAKE + FEE, [STAKE, FEE].sort()]); await (await s.open()).pass(); assert.equal(s.fed.paid.length, 2, 'once');
});
const devices = async (s, end) => {   // the stake made in one browser; the second one is the same player with the same rows
  const one = await s.open(); await s.stake(one); const two = storageOf(); for (const k of s.local.keys()) two.setItem(k, s.local.getItem(k)); const base = s.fed.bal, other = await s.open(SEED, null, NODES, two); end(); const ask = (t) => t.here().ask('collect', { contract: s.contractHex, order: 0 });
  return { base, ask, one, other };
};
for (const [name, end, what, sum] of [['won', (s) => { s.settle(toHex(refundKeyOf(roundKeyOf(s))), true); s.at(10 * MIN); }, 'payout', PAYOUT], ['called off, back at the expiry', (s) => s.at(3 * DAY), 'stake', STAKE]]) test(`#6892 two devices, a round ${name}: the money arrives once, the second says that the other one had it, never lost, and the first never says so`, async () => {
  const s = scene(), d = await devices(s, () => end(s)), x = await d.ask(d.other); assert.equal(x.collected, true, x.why); const y = await d.ask(d.one), again = await d.ask(d.other);
  assert.deepEqual([s.fed.bal - d.base, s.fed.paid, y.collected, y.elsewhere, y.lost, again.elsewhere, again.lost], [sum, [sum], false, { what, msat: String(sum) }, false, null, false], y.why);
});
test('#6892 two devices at the very same moment: the redeem that comes second brings nothing, and is not said as won here', async () => {
  const s = scene(), d = await devices(s, () => { s.settle(toHex(refundKeyOf(roundKeyOf(s))), true); s.at(10 * MIN); }); s.fed.first = true; const x = await d.ask(d.one); assert.equal(x.collected, false); assert.equal(s.fed.bal, d.base);
  const y = await d.ask(d.one); assert.deepEqual([y.elsewhere, y.lost, s.fed.bal - d.base], [{ what: 'payout', msat: String(PAYOUT) }, false, 0n]);
});
test('#6892 a stake the seats handed back on the other device is not lost; one that went to the pool is', async () => {
  for (const handed of [true, false]) { const s = scene(), a = await s.open(); await s.stake(a); s.settle('02' + 'ac'.repeat(32), true); s.S.handed = handed; s.at(10 * MIN); const l = await a.ask('collect', { contract: s.contractHex, order: 0 });
    assert.deepEqual([l.lost, l.elsewhere], handed ? [false, { what: 'stake', msat: String(STAKE) }] : [true, null], l.why); }
});

// kanban #6892: THE DEVICE IS LOST. A new browser, the same wallet, nothing of the round in it
const SAID = (tab) => async () => { for (let i = 0; i < 60; i++) { const r = await tab.ask('earlier'); assert.equal(r.ok, true, r.why); if (r.done && i > 1) return r.found; await wait(50); } assert.fail('the look never ended'); };
const lostDevice = async (end, series = false) => { const s = scene({ network: NETWORK_ID_TESTNET4, series }); await s.stake(await s.open(), true, FEE); end(s); const disk = storageOf(), b = await s.open(SEED, null, NODES, disk), base = s.fed.bal; return { s, disk, b, base, look: SAID(b) }; };
test('#6892 lost device, the round won: the new browser finds the payout with the wallet alone, says so once and collects it once', async () => {
  const { s, disk, b, base, look } = await lostDevice((x) => { x.settle(toHex(refundKeyOf(roundKeyOf(x))), true); x.at(DAY); }); assert.equal(s.fed.bal, base, 'nothing before the look');
  await look(); await wait(300); const found = await look(); assert.deepEqual(found.map((f) => [f.round, f.state, f.msat]), [[s.ridHex, 'coming', String(PAYOUT)]]); assert.equal(s.fed.bal - base, PAYOUT); await b.pass(); await b.pass(); assert.deepEqual(s.fed.paid, [PAYOUT]);
  const again = await s.open(SEED, null, NODES, disk), n = s.S.listed; assert.deepEqual(await SAID(again)(), []); s.at(DAY + 7 * 60 * MIN); assert.deepEqual(await SAID(again)(), [], 'six hours later it is known to be over'); assert.ok(s.S.listed > n); assert.deepEqual(s.fed.paid, [PAYOUT]);
});
test('#6892 lost device, the round called off: the new browser says when the stake comes back, over a reload too, and has it then', async () => {
  const { s, disk, base, look } = await lostDevice((x) => x.at(60 * MIN)); await look(); await wait(300); const [f] = await look(); assert.deepEqual([f.state, f.msat, f.back.block, f.back.now], ['waiting', String(STAKE), 1144, 1006]); assert.equal(s.fed.bal, base);
  const c = await s.open(SEED, null, NODES, disk); assert.deepEqual((await SAID(c)()).map((x) => x.state), ['waiting']);
  s.at(25 * 60 * MIN); const d = await s.open(SEED, null, NODES, disk); await d.pass(); assert.equal(s.fed.bal - base, STAKE); assert.deepEqual((await SAID(d)()).map((x) => [x.state, x.msat]), [['coming', String(STAKE)]]);
});
test('#6892 lost device, the round lost, or collected before the device was: nothing is said, and no row stays', async () => {
  for (const end of [(x) => { x.settle('02' + 'ac'.repeat(32), true); x.at(DAY); }, (x) => { x.settle(toHex(refundKeyOf(roundKeyOf(x))), false); x.at(DAY); }]) { const { s, disk, base, look } = await lostDevice(end); await look(); await wait(300); assert.deepEqual(await look(), []); assert.equal(s.S.listed, 7, 'it did look'); assert.ok(Object.keys(JSON.parse(disk.getItem(`arena.wallet.earlier.${idOf(SEED).slice(0, 16)}`)).looked).length, 'and knows it is over'); assert.equal(s.fed.bal, base); assert.ok(!disk.keys().some((k) => k.startsWith('arena.wallet.due.'))); }
});
test('#6892 a wallet made a moment ago looks for nothing, and the browser that made the round keeps its own row', async () => {
  const s = scene(), a = await s.open(SEED, { made: Date.now() }); await s.stake(a); assert.deepEqual(await SAID(a)(), []); assert.equal(s.S.listed || 0, 0);
  const t = scene({ network: NETWORK_ID_TESTNET4 }), c = await t.open(); await t.stake(c); t.at(60 * MIN); const b = await t.open(); assert.deepEqual(await SAID(b)(), []); assert.equal(t.S.listed, 7); assert.equal(JSON.parse(t.local.getItem(`arena.wallet.due.${idOf(SEED).slice(0, 16)}.${t.ridHex}.0`)).found, undefined);
});
// kanban #6892: A FOUND ROUND'S CONTRACT IS ONE SEVERAL SEATS HAND, and a row goes only when nothing is left of it
const SETTLES = (at, node) => ({ '/lock-settlement': () => ({ state: 'ACCEPTED', txid: 'ab'.repeat(32), moved: { payouts: [{ kind: 'qualifier', pk: '02' + 'ac'.repeat(32), msat: '190000' }] } }),
  '/identity': (u) => ({ node, sig: '00'.repeat(64), at, atSig: toHex(schnorr.sign(identityBoundDigest(fromHex(u.searchParams.get('nonce')), at), SEATS[0].sk)) }) });
for (const [name, other] of [['one slot and itself', { settlementSlots: 1, nodes: [SEATS[0].pk] }], ['an entry close in a year', { entryCloseMs: BigInt(Date.now() + 365 * DAY), startTimeMs: BigInt(Date.now() + 366 * DAY) }]]) test(`#6892 lost device, a series round, the first seat names ${name}: the win is found and paid`, async () => {
  let first = null; const { s, b, look } = await lostDevice((x) => { x.settle(toHex(refundKeyOf(roundKeyOf(x))), true); x.at(DAY); first = globalThis.fetch;
    globalThis.fetch = async (url, init) => { const u = new URL(String(url)); if (u.origin !== SEAT1) return first(url, init); if (u.pathname === '/round') { const c = { ...x.contract, ...other }; assert.equal(toHex(roundId(c)), x.ridHex); return new Response(encodeRoundContract(c)); }
      const own = other.settlementSlots && SETTLES(u.host, NODES[0].node)[u.pathname]; return own ? new Response(JSON.stringify(own(u))) : first(url, init); }; }, true);
  await look(); await wait(300); await b.pass(); assert.deepEqual(s.fed.paid, [PAYOUT]);
});
test('#6892 lost device, no seat answers the first look: it is made again some minutes later, not six hours', async () => {
  const { s, b, look } = await lostDevice((x) => { x.settle(toHex(refundKeyOf(roundKeyOf(x))), true); x.at(DAY); }); s.S.down = true; await look(); s.S.down = false; s.at(DAY + 2 * MIN); await look(); assert.deepEqual(s.fed.paid, [], 'not at once');
  s.at(DAY + 10 * MIN); await look(); await wait(300); await b.pass(); assert.deepEqual(s.fed.paid, [PAYOUT]);
});
test('#6892 lost device that had the payout, not yet the stake: the new browser waits for the stake, says so, and has it at the expiry', async () => {
  const { s, disk, look } = await lostDevice((x) => { x.S.settled = [{ kind: 'qualifier', pk: toHex(refundKeyOf(roundKeyOf(x))), msat: String(PAYOUT) }]; x.at(60 * MIN); });
  await look(); await wait(300); const [f] = await look(); assert.deepEqual([f.state, f.msat, f.back.block], ['waiting', String(STAKE), 1144], 'the stake alone, not the payout the other one had');
  const l = await (await s.open(SEED, null, NODES, disk)).ask('collect', { contract: s.contractHex, order: 0 }); assert.deepEqual([l.elsewhere, l.stakeOpen, l.lost, l.paid.payoutMsat], [{ what: 'payout', msat: String(PAYOUT) }, true, false, '0']);
  s.at(3 * DAY); const c = await s.open(SEED, null, NODES, disk); await c.pass(); await wait(300); assert.deepEqual(s.fed.paid, [STAKE]); assert.deepEqual((await SAID(c)()).map((x) => [x.state, x.msat]), [['coming', String(STAKE)]]);
  s.at(3 * DAY + 20 * MIN); await c.pass(); await wait(200); assert.ok(!disk.keys().some((k) => k.startsWith('arena.wallet.due.')), 'then the row goes');
});
test('#6892 lost device that had the payout, and at the first look no seat can say where the stake is locked: the row stays, and the stake comes at its expiry', async () => {
  const { s, disk, look } = await lostDevice((x) => { x.S.settled = [{ kind: 'qualifier', pk: toHex(refundKeyOf(roundKeyOf(x))), msat: String(PAYOUT) }]; x.S.busy = true; x.at(60 * MIN); });
  await look(); await wait(300); assert.ok(disk.keys().some((k) => k.startsWith('arena.wallet.due.')), 'still to be collected'); s.S.busy = false; s.at(3 * DAY); const c = await s.open(SEED, null, NODES, disk); await c.pass(); await wait(300); await c.pass(); assert.deepEqual(s.fed.paid, [STAKE]);
});

// kanban #7202: THE FEDERATION NEW MONEY GOES TO CHANGES FROM DAY TO DAY, THE WALLET DOES NOT
const OTHER_FED = inviteForGuardians(new Uint8Array(32).fill(0x5a), [{ peer: 0, url: 'wss://other.example' }]), OTHER_ID = '5a'.repeat(32);
test('#7202 a hand-over names another federation: the wallet stays where its sats are, the round entered before still pays, and it goes on in the other one only when it is empty', async () => {
  const s = scene(), home = toHex(s.contract.federationId), a = await s.open(), { mine } = await s.stake(a), base = s.fed.bal; s.settle(mine, true); s.at(10 * MIN); s.S.names = OTHER_FED;
  const b = await s.open(); await b.pass(); assert.equal(globalThis.FED_ID, home); assert.equal(s.fed.bal - base, PAYOUT, 'the payout is there'); const bal = await b.ask('balance'); assert.deepEqual([bal.ok, bal.mainMsat, bal.federation], [true, String(base + PAYOUT), home], bal.why);
  await b.pass(); assert.equal((await b.ask('balance')).federation, home, 'sats are left'); assert.deepEqual(s.fed.paid, [PAYOUT]);
  s.fed.stuck = true; await b.pass(); assert.equal((await b.ask('balance')).federation, home, 'no gateway answers: nothing can leave just now, and it is not empty');
  s.fed.bal = 40_000n; await b.pass(); await wait(200); assert.equal((await b.ask('balance')).federation, home, 'the rounds of his other browsers were not looked for yet: one of them may still pay here');
  await SAID(b)(); await b.pass(); await wait(200); assert.equal((await b.ask('balance')).federation, OTHER_ID, 'nothing is left'); assert.equal(globalThis.FED_ID, OTHER_ID);
  const c = await s.open(); assert.equal((await c.ask('balance')).federation, OTHER_ID, 'and it stays there');
});
test('#7202 an empty wallet with a round still open does not leave: the payout comes first', async () => {
  const s = scene(), home = toHex(s.contract.federationId), a = await s.open(), { mine } = await s.stake(a); s.fed.bal = 0n; s.S.names = OTHER_FED; const b = await s.open(); await b.pass(); await b.pass(); assert.equal((await b.ask('balance')).federation, home);
  s.settle(mine, true); s.at(10 * MIN); await b.pass(); await b.pass(); assert.deepEqual([s.fed.bal, (await b.ask('balance')).federation], [PAYOUT, home]);
});
test('#7202 a node he was not at yet: the frame opens where the login page knows his sats are, a new wallet where new money goes', async () => {
  const s = scene(), home = inviteForGuardians(s.contract.federationId, [{ peer: 0, url: 'wss://guardian.example' }]); s.S.names = OTHER_FED;
  const b = await s.open(SEED, { before: home }, NODES, storageOf()); assert.equal((await b.ask('balance')).federation, toHex(s.contract.federationId));
  const c = await s.open(OTHER, { made: Date.now() }, NODES, storageOf()); assert.equal((await c.ask('balance')).federation, OTHER_ID);
});

// A BROWSER THAT NEVER HAD THE WALLET, HIS ROUND IN AN EARLIER FEDERATION (kanban #7202, #6892): `sat` lie in the federation of today
const farAway = async ({ sat = 0n, won = true } = {}) => {
  const s = scene({ network: NETWORK_ID_TESTNET4 }), home = toHex(s.contract.federationId); await s.stake(await s.open(), true); if (won) s.settle(toHex(refundKeyOf(roundKeyOf(s))), true); s.at(DAY); s.fed.bal = sat; s.S.names = OTHER_FED;
  const disk = storageOf(), asked = [], b = await s.open(SEED, { elsewhere: true }, NODES, disk); globalThis.FRAME_INVITE = async (c) => { asked.push(toHex(c.federationId)); return inviteForGuardians(c.federationId, [{ peer: 0, url: 'wss://guardian.example' }]); };
  globalThis.setInterval = (f, ms, ...a) => { if (ms === 60000) { b.passes.push(f); return 0; } return realEvery(f, ms, ...a); };   // it may start again outside a pass of the test
  const at = async () => (await (await whenRead(b)).ask('balance')).federation; assert.equal(await at(), OTHER_ID); await SAID(b)(); await wait(300); return { s, home, disk, b, asked, at, pass: async () => { await b.pass(); await wait(250); await whenRead(b); } };
};
test('#7202 lost device, the round won in an earlier federation: the empty wallet goes there by itself, has the payout once, and comes back when it is spent', async () => {
  const { s, home, at, pass, asked } = await farAway(); await pass(); assert.equal(await at(), home); await pass(); assert.deepEqual([s.fed.paid, s.fed.bal, asked[0]], [[PAYOUT], PAYOUT, home]);
  await pass(); assert.equal(await at(), home, 'his winnings are here'); s.fed.bal = 0n; await pass(); assert.equal(await at(), OTHER_ID); await pass(); await pass(); assert.deepEqual([await at(), s.fed.paid], [OTHER_ID, [PAYOUT]], 'and it stays');
});
test('#7202 lost device, a round in an earlier federation while sats lie in this one: named with its amount and what to do, nothing is left behind; it goes once they are out', async () => {
  const { s, home, b, at, pass } = await farAway({ sat: 5_000_000n }); await pass(); assert.equal(await at(), OTHER_ID); const { note } = await b.ask('balance'); assert.match(String(note), /100 sat, is in another federation.*withdraw/); assert.doesNotMatch(String(note), /where you used it last/); assert.deepEqual(s.fed.paid, []);
  s.fed.bal = 0n; await pass(); await pass(); assert.deepEqual([await at(), s.fed.paid], [home, [PAYOUT]]);
});
test('#7202 the earlier federation does not answer: the wallet does not stay shut in it, keeps the round and tries again hours later', async () => {
  const { s, home, disk, b, at, pass } = await farAway(); s.fed.down = true; await pass(); assert.equal(await at(), home); shift += 31 * MIN; await pass(); assert.equal(await at(), OTHER_ID, 'back where he can play'); assert.ok(disk.keys().some((k) => k.startsWith('arena.wallet.due.') && k.includes(s.ridHex)), 'the round is kept');
  shift += 60 * MIN; await pass(); assert.equal(await at(), OTHER_ID); s.fed.down = false; shift += 6 * 60 * MIN; await SAID(b)(); await pass(); await pass(); assert.deepEqual([await at(), s.fed.paid], [home, [PAYOUT]]);
});
test('#7202 a wallet that would go on looks once more for rounds of other browsers when the last look is an hour old: one that ended since pays first', async () => {
  const s = scene({ network: NETWORK_ID_TESTNET4 }), home = toHex(s.contract.federationId); await s.stake(await s.open(), true); const lock = s.S.lock; s.S.lock = null; /* it runs: no seat lists it yet */ s.S.names = OTHER_FED; const disk = storageOf(), b = await s.open(SEED, { before: inviteForGuardians(s.contract.federationId, [{ peer: 0, url: 'wss://guardian.example' }]) }, NODES, disk); await SAID(b)();
  s.S.lock = lock; s.settle(toHex(refundKeyOf(roundKeyOf(s))), true); s.fed.bal = 0n; s.at(60 * MIN); await b.pass(); await wait(200); assert.equal((await b.ask('balance')).federation, home, 'not on an old look');
  await SAID(b)(); await wait(300); await b.pass(); assert.deepEqual([s.fed.paid, (await b.ask('balance')).federation], [[PAYOUT], home]);
});

// kanban #6019: THE FIRST POINT OF A WALLET MADE JUST NOW
test('#6019 a wallet made just now asks the federation how long its history is and keeps that as its first point; one that is read back does not', async () => {
  for (const made of [true, false]) {
    const s = scene(), old = globalThis.WebSocket, base = globalThis.FED_CLIENT; s.S.names = inviteForGuardians(s.contract.federationId, Array.from({ length: 7 }, (_, i) => ({ peer: i, url: `wss://g${i}.example` })));
    globalThis.FED_CLIENT = () => Object.assign(base(), { guardians: async () => JSON.stringify({ guardians: 7, threshold: 5 }) });
    globalThis.WebSocket = class extends old { constructor(url) { super(url); this.guardian = /g\d\.example/.test(url); } send(t) { if (!this.guardian) return super.send(t); const m = JSON.parse(t), mint = m.method.startsWith('module_1_'); setTimeout(() => this.onmessage && this.onmessage({ data: JSON.stringify({ id: m.id, ...(mint ? { result: m.method.endsWith('count') ? 1_600_000 : 'ab'.repeat(32) } : { error: 'no' }) }) }), 0); } };
    try { await s.open(OTHER, made ? { made: Date.now() } : { made: Date.now() - DAY }); await wait(300); } finally { globalThis.WebSocket = old; }
    const k = s.local.keys().find((x) => x.startsWith('arena.wallet.point.')); assert.equal(!!k, made); if (made) assert.equal((await import('../src/restore-point.js')).pointOfText(s.local.getItem(k)).n, 1_590_000);
  }
});

// kanban #7593, #5414: EVERY PLACE KEEPS A COPY OF THE WALLET; one that was not the last to be used is read on before its number is said
const keepingRelay = () => { const kept = new Map(), R = { silent: false, kept, asked: 0 };
  R.Socket = class extends EventTarget { constructor() { super(); setTimeout(() => this.onopen && this.onopen(), 0); } close() {}
    send(t) { if (R.silent) return; const m = JSON.parse(t), say = (x) => setTimeout(() => this.onmessage && this.onmessage({ data: JSON.stringify(x) }), 0); if (m[0] === 'EVENT') { const e = m[1], k = e.pubkey + e.tags[0][1], was = kept.get(k); if (!was || e.created_at > was.created_at) kept.set(k, e); say(['OK', e.id, true, '']); } else { R.asked++; for (const e of kept.values()) if (m[2].authors.includes(e.pubkey) && m[2]['#d'].includes(e.tags[0][1])) say(['EVENT', m[1], e]); say(['EOSE', m[1]]); } } }; return R; };
const withRelay = async (f) => { const old = globalThis.WebSocket, R = keepingRelay(); globalThis.WebSocket = R.Socket; try { await f(R); } finally { globalThis.WebSocket = old; } };
const bal = async (t) => { let b; for (let i = 0; i < 200; i++) { b = await t.here().ask('balance'); if (b.ok) return b.mainMsat; await wait(50); } return b.why; };
test('#7593 a node\'s copy, opened again after the wallet was used at another node: read on before its number is said; not used elsewhere, it opens as it is', () => withRelay(async (R) => {
  const s = scene(), two = storageOf(), n = () => globalThis.FED_RECOVERED, a = await s.open(); assert.equal(await bal(a), String(START)); await wait(100); const first = n();
  const again = await s.open(); assert.equal(await bal(again), String(START)); assert.equal(n(), first, 'nobody else used it: nothing is read'); await s.fund(again); assert.equal((await again.ask('pocket.taken', { round: s.ridHex, session: 'ab'.repeat(32) })).ok, true); await wait(150);
  const own = await s.open(); await bal(own); assert.equal(n(), first, 'its own use is no reason either');
  const b = await s.open(SEED, null, NODES, two); await bal(b); await wait(150); const other = n(); assert.ok(other > first, 'the first time there it is read back in full');
  const back = await s.open(); assert.equal(await bal(back), String(s.fed.bal)); assert.equal(n(), other + 1, 'read on once'); await wait(150);
  const still = await s.open(); await bal(still); assert.equal(n(), other + 1, 'and then it is the newest one');
}));
test('#7593 the relay does not answer: the copy is read on rather than an old number said as true, and what it could not tell is told later', () => withRelay(async (R) => {
  const s = scene(), n = () => globalThis.FED_RECOVERED; await bal(await s.open()); await wait(100); const was = n(); R.silent = true; const b = await s.open(); await wait(3300); assert.equal(await bal(b), String(START)); assert.equal(n(), was + 1);
  assert.ok(s.local.keys().some((k) => k.startsWith('arena.wallet.untold.'))); R.silent = false; const c = await s.open(); await bal(c); await wait(200); assert.ok(!s.local.keys().some((k) => k.startsWith('arena.wallet.untold.'))); const m = n(); await bal(await s.open()); assert.equal(n(), m);
}));
test('#7593 two places open at once: the one left behind says so beside its number, and reads nothing behind the other\'s back', () => withRelay(async (R) => {
  const s = scene(), a = await s.open(); await bal(a); await wait(100); const b = await s.open(SEED, null, NODES, storageOf()); await bal(b); await s.fund(b.here()); await wait(150); const n = globalThis.FED_RECOVERED;
  a.here(); await a.pass(); await wait(100); const r = await a.ask('balance'); assert.match(String(r.note), /used at another place/); assert.equal(globalThis.FED_RECOVERED, n);
}));
// kanban #5414 (critic 2026-12-25): what one copy did is heard of by the others, whichever of them is used next, and nobody can follow a player's rounds by it
const useAt = async (s, tab) => { tab.here(); s.fed.notes.set(`gift${s.fed.notes.size}`, 5000n); assert.equal((await tab.ask('receive', { ecash: `gift${s.fed.notes.size - 1}` })).ok, true); await wait(200); };
const readsAtOpen = async (s, disk) => { const n = globalThis.FED_RECOVERED; await bal(await s.open(SEED, null, NODES, disk)); await wait(250); return globalThis.FED_RECOVERED - n; };
const pair = async () => { const s = scene(), one = storageOf(), two = storageOf(), a = await s.open(SEED, null, NODES, one); await bal(a); await wait(150); const b = await s.open(SEED, null, NODES, two); await bal(b); await wait(250); return { s, one, two, a, b }; };
test('#7593 used at one place, then at another that has not read it: its name is not lost under the other\'s, and both are read on', () => withRelay(async () => {
  const { s, one, two, a, b } = await pair(); await useAt(s, a); await useAt(s, b); assert.match(String((await b.ask('balance')).note), /used at another place/);
  await useAt(s, b); assert.equal(await readsAtOpen(s, two), 1, 'the second use hides it no more than the first'); assert.equal(await readsAtOpen(s, two), 0, 'once'); assert.equal(await readsAtOpen(s, one), 1);
}));
test('#7593 a player\'s rounds at one place write one record, not one each', () => withRelay(async (R) => {
  const { s, a } = await pair(); let writes = 0; const set = R.kept.set.bind(R.kept); R.kept.set = (...x) => { writes += 1; return set(...x); };
  for (let i = 0; i < 4; i++) await useAt(s, a); assert.equal(writes, 1);
}));
test('#7593 used at one place while the other is still reading: the reader\'s name was there before it began, so that use is told, and read the next time', () => withRelay(async (R) => {
  const { s, two, a } = await pair(); await useAt(s, a); let done; for (const k of two.keys().filter((x) => x.startsWith('arena.wallet.last.'))) two.setItem(k, String(s.fed.bal));   // B's old number is by chance the one of now: nothing else makes it leave its name
  globalThis.FED_RESTORED = new Promise((ok) => { done = ok; }); const b = await s.open(SEED, null, NODES, two); await wait(400);   // B reads, and is held in it
  await useAt(s, a); globalThis.FED_RESTORED = null; done(); await bal(b); await wait(250); assert.match(String((await b.here().ask('balance')).note), /used at another place/); assert.equal(await readsAtOpen(s, two), 1); assert.equal(await readsAtOpen(s, two), 0);
  let writes = 0; const set = R.kept.set.bind(R.kept); R.kept.set = (...x) => { writes += 1; return set(...x); }; for (let i = 0; i < 3; i++) { a.here(); await a.pass(); await wait(100); b.here(); await b.pass(); await wait(100); } assert.equal(writes, 0, 'open pages tell each other nothing new');
}));
test('#5414 a win the frame collects by itself is told at once, and one its tab was closed over at the next open', () => withRelay(async () => {
  for (const how of ['told', 'closed']) {
    const { s, one, two, a } = await pair(); a.here(); const { mine } = await s.stake(a); assert.equal((await a.ask('pocket.taken', { round: s.ridHex, session: 'ab'.repeat(32) })).ok, true); await a.ask('balance'); await wait(200); await readsAtOpen(s, two);
    if (how === 'told') { s.settle(mine, true); s.at(10 * MIN); a.here(); await a.pass(); await wait(250); assert.ok(s.fed.paid.includes(PAYOUT)); }
    else { s.fed.bal += 7000n; await bal(await s.open(SEED, null, NODES, one)); await wait(250); }
    assert.equal(await readsAtOpen(s, two), 1, how);
  }
}));
test('#5414 the frame says at the relay that its wallet runs on a pocket, once, and again until it is kept; the wallet\'s own page never does', () => withRelay(async (R) => {
  const { pocketWord } = await import('../src/wallet-point.js'), word = () => pocketWord({ curve: pageCurve, WebSocketImpl: R.Socket, readMs: 200 }), seed = fromHex(SEED);
  assert.equal(await word().says(seed), 'none'); R.silent = true; assert.equal(await word().says(seed), null, 'no answer is not "none"');
  const s = scene(), a = await s.open(); await wait(3300); R.silent = false; assert.equal(await word().says(seed), 'none'); a.here(); for (let i = 0; i < 40 && await word().says(seed) !== 'runs'; i++) await a.pass(); assert.equal(await word().says(seed), 'runs');
  assert.equal(await word().says(fromHex(OTHER)), 'none', 'another wallet'); const n = R.kept.size; await s.open(SEED, null, NODES, storageOf()); await wait(200); assert.equal([...R.kept.keys()].length, n + 0, 'one record a wallet');
}));
test('#7202 "My wallet" after a move is told both federations: it opens in the old one, and goes on once that is empty', async () => {
  const s = scene(), home = toHex(s.contract.federationId), old = inviteForGuardians(s.contract.federationId, [{ peer: 0, url: 'wss://guardian.example' }]), { pairedMessage } = await import('../src/wallet-frame.js'); s.S.names = OTHER_FED;
  const m = pairedMessage({ seedHex: SEED, nodes: NODES, federation: OTHER_FED, before: old }); assert.equal(m.before, old);
  const b = await s.open(SEED, { before: m.before }, NODES, storageOf()); assert.equal((await b.ask('balance')).federation, home); s.fed.bal = 0n; await SAID(b)(); await b.pass(); await wait(250); assert.equal((await b.ask('balance')).federation, OTHER_ID);
});
test('#7202 the lobby still holds sats of a pocket in the wallet\'s federation: the wallet waits for them; few sats that cannot go along are named', async () => {
  const s = scene(), home = toHex(s.contract.federationId); await s.open(); s.S.names = OTHER_FED; const b = await s.open(); s.fed.bal = 40_000n; s.fed.stuck = true;
  await SAID(b)(); await b.ask('balance', { holds: [home] }); await b.pass(); assert.equal((await b.ask('balance', { holds: [home] })).federation, home, 'they are on their way back');
  await b.ask('balance', { holds: [OTHER_ID] }); await b.pass(); await wait(200); const r = await b.ask('balance'); assert.equal(r.federation, OTHER_ID); assert.match(String(r.note), /40 sat stayed behind/);
  shift += 8 * DAY; assert.doesNotMatch(String((await b.ask('balance')).note), /stayed behind/);
});
test('#7202 a browser new to a wallet that may lie in another federation says so beside the number; one that has opened it before does not', async () => {
  const s = scene(), b = await s.open(SEED, { elsewhere: true }, NODES, storageOf()); assert.match(String((await b.ask('balance')).note), /new to your wallet.*another federation/);
  const c = scene(); await c.open(); const d = await c.open(SEED, { elsewhere: true }); assert.doesNotMatch(String((await d.ask('balance')).note), /new to your wallet/);
});

// kanban #6409, #7020: TOO FEW SEATS AT THE FIRST TRY (a roll; the node he plays at never signs): the second one completes it, or says what still can
test('#6409 four seats sign, one more comes back: the same ticket is asked for again and stands; a frame opened anew does the same', async () => {
  for (const anew of [false, true]) { const s = scene(); let a = await s.open(); s.S.off = [5, 6]; const no = await s.fund(a); assert.equal(no.ok, false); assert.match(no.why, /signed by 4 of the round's seats, 5 are needed/); assert.equal(s.fed.sends.size, 0, 'nothing was paid');
    s.S.off = [6]; s.at(20_000); if (anew) a = await s.open(); const r = await s.fund(a); assert.equal(r.ok, true, r.why); assert.equal(s.fed.sends.size, 1); }
});
test('#7020 the first ticket is too old when enough seats are back: a round open for long goes on under the next order, one tap later; a short one says so and uses up no place', async () => {
  const { pocketNext, pocketOrder } = await import('../src/pocket-lobby.js'), { POCKET_TRY_NEXT } = await import('../src/wallet-frame.js');
  const late = async (openMs) => { const s = scene({ openMs }); const a = await s.open(); s.S.off = [5, 6]; assert.equal((await s.fund(a)).ok, false); s.S.off = []; s.at(3 * MIN); return { s, a, r: await s.fund(a) }; };
  const day = await late(8 * 60 * MIN); assert.deepEqual([day.r.ok, day.r.next, day.r.why], [false, true, POCKET_TRY_NEXT]); assert.equal(day.s.fed.sends.size, 0);
  const tab = storageOf(); assert.equal(pocketNext(tab, day.s.ridHex, 0, day.r.why), POCKET_TRY_NEXT); const order = pocketOrder(tab, day.s.ridHex, 0); assert.equal(order, 1);
  const got = await day.a.ask('pocket.fund', { contract: day.s.contractHex, needMsat: '120000', session: 'ab'.repeat(32), order }); assert.equal(got.ok, true, got.why); assert.equal(got.order, 1); assert.equal(day.s.fed.sends.size, 1);
  const lost = scene({ openMs: 8 * 60 * MIN }), l = await lost.open(); lost.S.off = [5, 6]; await lost.fund(l); lost.S.off = []; lost.at(3 * MIN); const gone = await (await lost.open(SEED, null, NODES, storageOf())).ask('pocket.fund', { contract: lost.contractHex, needMsat: '120000', session: 'ab'.repeat(32), order: 0 });
  assert.deepEqual([gone.ok, gone.funded, gone.next], [false, true, undefined], 'a browser that forgot it does not say that nothing was paid');
  const short = await late(5 * MIN); assert.equal(short.r.ok, false); assert.equal(short.r.next, undefined); assert.match(short.r.why, /5 are needed/);
  const s = scene({ openMs: 8 * 60 * MIN }), b = await s.open(); s.S.off = [5, 6]; await s.fund(b); s.at(3 * MIN); const still = await s.fund(b); assert.equal(still.next, undefined, 'too few seats are there: the next order would find no more');
});

// kanban #7307: A SECOND ORDER IN THE SAME WINDOW is an entry of its own: its own round key, ticket and pocket. One entry still gets one pocket
// a wallet just opened may still be reading itself back: it refuses with `restoring`, pays nothing, and is asked again
const fundWhenRead = async (t, args) => { for (;;) { const r = await t.ask('pocket.fund', args); if (!r.restoring) return r; await wait(20); } };
test('#7307 two entries of one round: a pocket each, held, taken, given back and kept over a reload apart from each other; an entry never gets two', async () => {
  const s = scene(), a = await s.open(), session = 'ab'.repeat(32), fund = (t, order) => fundWhenRead(t, { contract: s.contractHex, needMsat: '120000', session, order }), states = async (t) => (await t.ask('pockets')).pockets.map((p) => `${p.order} ${p.state}`).sort();
  const one = await fund(a, 0), two = await fund(a, 1); assert.deepEqual([one.ok, two.ok, two.order], [true, true, 1], two.why); assert.notEqual(one.player, two.player); assert.notEqual(one.ecash, two.ecash); assert.equal(s.fed.sends.size, 2);
  for (const order of [0, 1]) assert.match((await fund(a, order)).why, /already funded/); assert.equal(s.fed.sends.size, 2, 'an entry is paid once');
  assert.equal((await a.ask('pocket.taken', { round: s.ridHex, session, order: 0 })).ok, true); const back = await a.ask('pocket.return', { round: s.ridHex, session, order: 1, ecash: two.ecash }); assert.equal(back.ok, true, back.why); assert.deepEqual(await states(a), ['0 funded', '1 returned'], 'the first one is still in play');
  const b = await s.open(); assert.deepEqual(await states(b), ['0 funded', '1 returned'], 'after a reload'); assert.match((await fund(b, 0)).why, /already funded|paid/); const again = await fund(b, 1); assert.equal(again.ok, true, again.why);
});
test('#7307 an older lobby names the round alone: "taken" is the newest funded pocket, notes given back go by the notes, and notes of no pocket move nothing', async () => {
  const s = scene(), a = await s.open(), session = 'ab'.repeat(32), fund = (order) => fundWhenRead(a, { contract: s.contractHex, needMsat: '120000', session, order }), states = async () => (await a.ask('pockets')).pockets.map((p) => `${p.order} ${p.state}`).sort();
  const one = await fund(0), two = await fund(1); assert.deepEqual([one.ok, two.ok], [true, true], two.why);
  assert.equal((await a.ask('pocket.taken', { round: s.ridHex, session })).ok, true); s.fed.notes.delete(two.ecash);
  const no = await a.ask('pocket.return', { round: s.ridHex, session, ecash: 'notes of nobody' }); assert.equal(no.ok, false); assert.match(no.why, /nothing was moved/); assert.deepEqual(await states(), ['0 funded', '1 funded']);
  const back = await a.ask('pocket.return', { round: s.ridHex, session, ecash: one.ecash }); assert.equal(back.ok, true, back.why); assert.deepEqual(await states(), ['0 returned', '1 funded'], 'the first one came back, the second is still in play');
});
test('#7307 notes handed in with "receive" mark the pocket of their order, never the round\'s other one', async () => {
  const s = scene(), a = await s.open(), session = 'ab'.repeat(32), fund = (order) => fundWhenRead(a, { contract: s.contractHex, needMsat: '120000', session, order }), states = async () => (await a.ask('pockets')).pockets.map((p) => `${p.order} ${p.state}`).sort();
  await fund(0); const two = await fund(1); assert.equal(two.ok, true, two.why);
  const r = await a.ask('receive', { round: s.ridHex, order: 1, ecash: two.ecash }); assert.equal(r.ok, true, r.why); assert.deepEqual(await states(), ['0 funded', '1 returned']);
});
test('#7307 the lobby names the entry whose pocket it takes, gives back and reports: a second order whose notes it could not take is given back as the second', async () => {
  const s = scene(), a = await whenRead(await s.open()), P = a.lobby(), take = async (ecash) => { s.fed.notes.delete(ecash); return { state: 'Success' }; };
  assert.equal((await P.fund({ contractHex: s.contractHex, needMsat: 120000n, order: 0, receive: take })).ok, true); const no = await P.fund({ contractHex: s.contractHex, needMsat: 120000n, order: 1, receive: async () => { throw new Error('the wallet is busy'); } }); assert.deepEqual([no.ok, no.returned], [false, true], no.why);
  assert.deepEqual((await a.ask('pockets')).pockets.map((p) => `${p.order} ${p.state}`).sort(), ['0 funded', '1 returned']); assert.equal((await P.fund({ contractHex: s.contractHex, needMsat: 120000n, order: 1, receive: take })).ok, true, 'and it can be tried again');
});

// ---- the ways between an earlier federation and today's (kanban #7202)
const alone = async (o) => { const x = await farAway({ ...o, sat: 5_000_000n }); assert.equal(await x.at(), OTHER_ID); return x; };
const dueRow = (x) => x.disk.keys().find((k) => k.startsWith('arena.wallet.due.'));
const addFar = (x, fill) => { const k = dueRow(x), r = JSON.parse(x.disk.getItem(k)), c = { ...x.s.contract, federationId: new Uint8Array(32).fill(fill) }, key = k.replace(x.s.ridHex, toHex(roundId(c))); x.disk.setItem(key, JSON.stringify({ ...r, contract: toHex(encodeRoundContract(c)) })); return key; };
const last = (x, k) => { const v = x.disk.getItem(k); x.disk.removeItem(k); x.disk.setItem(k, v); };
const there = async () => { const x = await alone(); x.s.fed.bal = 0n; await x.pass(); await x.pass(); assert.deepEqual([await x.at(), x.s.fed.paid], [x.home, [PAYOUT]]); return x; };
const NOTE = async (x) => String((await x.b.ask('balance')).note);
test('#7202 C2-2 the first earlier federation names no invite: the won round in the second is still collected, and the first stays on the list', async () => {
  const x = await alone(), won = dueRow(x), k = addFar(x, 0x33); last(x, won); x.s.fed.bal = 0n; const was = globalThis.FRAME_INVITE; globalThis.FRAME_INVITE = async (c) => (toHex(c.federationId) === x.home ? was(c) : null);
  for (let i = 0; i < 4; i++) await x.pass(); assert.deepEqual([await x.at(), x.s.fed.paid], [x.home, [PAYOUT]]); assert.ok(x.disk.getItem(k));
});
test('#7202 C2-3 the balance there does not answer for 30 minutes: home with the place noted, whatever its row says, and it is looked at again hours later', async () => {
  const x = await there(), k = `arena.wallet.due.${idOf(SEED).slice(0, 16)}.${x.s.ridHex}.0`; x.disk.setItem(k, JSON.stringify({ contract: toHex(encodeRoundContract(x.s.contract)), order: 0, nothing: 'none', lookedMs: Date.now() + 40 * MIN }));
  x.s.fed.mute = true; shift += 31 * MIN; await x.pass(); x.s.fed.mute = false; assert.equal(await x.at(), OTHER_ID); assert.match(await NOTE(x), /earlier federation was not read/);
  x.s.fed.bal = 0n; shift += 7 * 60 * MIN; await SAID(x.b)(); await x.pass(); assert.equal(await x.at(), x.home, 'looked at again'); x.s.fed.bal = PAYOUT; assert.match(await NOTE(x), new RegExp(`${PAYOUT / 1000n} sat lie in an earlier federation.*Withdraw`));
});
test('#7202 100 sat or more there: "Back to today\'s games" goes home at once, the amount stays noted, he is not taken there again by itself, one tap leads back', async () => {
  const x = await there(), n = PAYOUT / 1000n, b = await x.b.ask('balance'); assert.match(b.note, new RegExp(`${n} sat lie in an earlier federation`)); assert.deepEqual(b.way, { go: 'home', label: "Back to today's games" });
  const no = await x.b.ask('deposit', { msat: '1000000' }); assert.equal(no.ok, false); assert.match(no.why, /Back to today's games/); assert.equal(await x.at(), x.home);
  const f = await x.b.ask('pocket.fund', {}); assert.equal(f.ok, false); assert.match(f.why, /Back to today's games/); assert.equal(f.way.go, 'home');
  assert.equal((await x.b.ask('place', { go: 'home' })).ok, true); assert.equal(await x.at(), OTHER_ID); x.s.fed.bal = 0n; assert.match(await NOTE(x), new RegExp(`${n} sat wait in an earlier federation`));
  shift += 8 * 60 * MIN; await SAID(x.b)(); await x.pass(); await x.pass(); assert.equal(await x.at(), OTHER_ID);
  const w = (await x.b.ask('balance')).way; assert.equal(w.go, x.home); assert.equal((await x.b.ask('place', { go: w.go })).ok, true); assert.equal(await x.at(), x.home); assert.equal((await x.b.ask('place', { go: 'ab'.repeat(32) })).ok, false);
});
test('#7202 a deposit asked for while the wallet is away with less than 100 sat: it goes home before any invoice is asked for, the few sats stay noted', async () => {
  const x = await there(); x.s.fed.bal = 40_000n;
  await x.b.ask('deposit', { msat: '1000000' }); assert.equal(await x.at(), OTHER_ID); assert.match(await NOTE(x), /40 sat wait in an earlier federation/);
});
test('#7202 two earlier federations with a won round each: both are collected, one move a look', async () => {
  const x = await alone(), k = addFar(x, 0x33), far2 = '33'.repeat(32), seen = []; x.s.fed.bal = 0n; let row2 = x.disk.getItem(k);
  for (let i = 0; i < 8; i++) { const was = await x.at(); await x.pass(); const at = await x.at(); if (at !== was) seen.push(at.slice(0, 4)); if (at === far2) x.disk.removeItem(k); if (x.s.fed.bal) x.s.fed.bal = 0n; }
  assert.ok(row2); assert.deepEqual(x.s.fed.paid, [PAYOUT]); assert.deepEqual([...seen].sort(), [x.home.slice(0, 4), '3333', OTHER_ID.slice(0, 4)].sort(), 'each once, then home'); assert.equal(seen.at(-1), OTHER_ID.slice(0, 4));
});
test('#7202 a tap while a stake is being funded does not strand the stake', async () => {
  const s = scene({ network: NETWORK_ID_TESTNET4 }), disk = storageOf(), f = globalThis.fetch; let open, held = 0, on = false; const gate = new Promise((ok) => { open = ok; }); globalThis.fetch = async (...x) => { if (on) { held += 1; await gate; } return f(...x); };
  const a = await s.open(SEED, null, NODES, disk); await a.ask('balance'); await wait(1500);
  disk.setItem(`arena.wallet.federation.${idOf(SEED).slice(0, 16)}.places`, '{}');
  const key = disk.keys().find((k) => k.endsWith(`.${idOf(SEED).slice(0, 16)}`) && String(disk.getItem(k)).startsWith('fed1')); assert.ok(key, 'invite row');
  disk.setItem(`${key}.places`, JSON.stringify({ [OTHER_ID]: { invite: OTHER_FED, sat: 5000, rounds: [], atMs: Date.now() } }));
  on = true;
  const fund = a.ask('pocket.fund', { contract: s.contractHex, needMsat: '120000', session: 'ab'.repeat(32), order: 0, confirms: true }); await wait(300);
  const tap = await a.ask('place', { go: OTHER_ID }), sentAtTap = s.fed.sends.size; open(); const r = await fund; globalThis.fetch = f; const at = (await a.ask('balance')).federation;
  s.fed.receiving = async () => { throw new Error('notes of another federation'); }; shift += 4 * MIN; await a.pass(); await wait(300);
  const home = await a.ask('place', { go: 'home' });
  assert.deepEqual([tap.ok, at === OTHER_ID, r.ok], [false, false, true], `${tap.why} / ${r.why}`); assert.match(tap.why, /still on their way/);
  assert.equal(home.ok, true, home.why);
});
// A player at home with sats noted in an earlier federation; `held` keeps one call open: the first one made after arm()
// (a seed of its own each time: a wallet client once opened is kept for its seed, and a later scene's stand-in would not be asked)
let atHomeSeeds = 0;
const atHome = async (invoiced = null) => {
  const seed = (0x41 + atHomeSeeds++).toString(16).repeat(32);
  const s = scene({ network: NETWORK_ID_TESTNET4 }), disk = storageOf(), make = globalThis.FED_CLIENT, f = globalThis.fetch; let open, on = null; const gate = new Promise((ok) => { open = ok; }), held = { hit: 0 };
  let coming = false; const stall = async (what) => { if (on !== what) return; held.hit += 1; if (what !== 'fetch') on = null; await gate; };
  globalThis.FED_CLIENT = () => { const fed = globalThis.FED_ID, c = make(); if (invoiced) c.receive = async () => { invoiced.push(fed); return JSON.stringify({ invoice: 'lntb-h3', operation: 'h3' }); }; return { ...c, async issuingDetail() { return coming ? '[{}]' : c.issuingDetail(); }, async balanceMsat() { await stall('balance'); return c.balanceMsat(); }, async receiveEcash(e) { await stall('receive'); return c.receiveEcash(e); } }; };
  globalThis.fetch = async (...x) => { await stall('fetch'); return f(...x); };
  const a = await s.open(seed, null, NODES, disk); await a.ask('balance'); await wait(1500);
  const key = disk.keys().find((k) => k.endsWith(`.${idOf(seed).slice(0, 16)}`) && String(disk.getItem(k)).startsWith('fed1'));
  disk.setItem(`${key}.places`, JSON.stringify({ [OTHER_ID]: { invite: OTHER_FED, sat: 5000, rounds: [], atMs: Date.now() } }));
  return { s, a, held, arm: (what) => { on = what; }, open, issuing: () => { coming = true; }, places: () => JSON.parse(disk.getItem(`${key}.places`)), done: () => { globalThis.fetch = f; globalThis.FED_CLIENT = make; } };
};
for (const [name, what, ask, args] of [['a collect', 'fetch', 'collect', (s) => ({ contract: s.contractHex, order: 0 })], ['a receive', 'receive', 'receive', () => ({ ecash: 'notes:1:x' })],
  ['a deposit whose invoice is being made', 'balance', 'deposit', () => ({ msat: '1000000' })]]) test(`#7202 a tap during ${name}: the wallet goes only when it has ended`, async () => {
  const x = await atHome(); x.arm(what); const run = x.a.ask(ask, args(x.s)); await wait(300); assert.ok(x.held.hit, 'the ask is running');
  let tapped = null; const tap = x.a.ask('place', { go: OTHER_ID }).then((r) => { tapped = r; return r; }); await wait(700);
  const early = tapped; x.open(); const r = await run, t = await tap; x.done();
  assert.equal(early, null, `the tap did not wait: ${JSON.stringify(early)}`); assert.ok(t.ok || /open invoice/.test(t.why), t.why); assert.ok(r, 'the ask was answered');
});
test('#7202 money asked while a move is decided waits for it and runs after', async () => {
  const x = await atHome(); x.arm('balance'); const tap = x.a.ask('place', { go: OTHER_ID }); await wait(300); assert.ok(x.held.hit, 'the move is being decided');
  let said = null; const got = x.a.ask('receive', { ecash: 'notes:1:x' }).then((r) => { said = r; return r; }); await wait(500); const early = said; x.open(); const t = await tap, g = await got; x.done();
  assert.equal(early, null, 'not answered while the move is decided'); assert.equal(t.ok, true, t.why); assert.match(g.why, /being restored/, 'answered by the wallet of the new federation, not yet read back there');
});
test('#7202 the look by itself does not move the wallet while notes are being taken in', async () => {
  const x = await alone(); x.s.fed.bal = 0n; let open, held = 0; const gate = new Promise((ok) => { open = ok; }); x.s.fed.receiving = async () => { held += 1; await gate; };
  const got = x.b.ask('receive', { ecash: 'notes:1:x' }); await wait(300); assert.ok(held); await x.pass(); await x.pass(); const during = await x.at(); x.s.fed.receiving = async () => { throw new Error('refused'); }; open(); await got;
  await x.pass(); await x.pass(); assert.deepEqual([during, await x.at()], [OTHER_ID, x.home], 'stayed while it ran, went after');
});
test('#7202 a tap with notes still being issued: the federation left is kept as not read, never dropped as empty', async () => {
  const x = await atHome(); x.s.fed.bal = 0n; x.issuing(); const t = await x.a.ask('place', { go: OTHER_ID }); x.done(); assert.equal(t.ok, true, t.why);
  assert.deepEqual(Object.entries(x.places()).filter(([f]) => f !== OTHER_ID).map(([, p]) => p.sat), [null]);
});
test('#7202 H2 100 sat or more in a kept federation that the hand-over left for another: shown with the way back; with one federation nothing', async () => {
  const one = scene({ network: NETWORK_ID_TESTNET4 }), d1 = storageOf(), a = await one.open(SEED, { before: undefined }, NODES, d1); await opened(a); const only = await a.ask('balance'); assert.deepEqual([only.way || null, /earlier federation/.test(String(only.note))], [null, false]);
  const s = scene({ network: NETWORK_ID_TESTNET4 }), disk = storageOf(), b = await s.open('0a'.repeat(32), { before: OTHER_FED }, NODES, disk); await opened(b); const r = await b.ask('balance');
  assert.equal(r.federation, OTHER_ID, 'the wallet stays where it was'); assert.equal(r.way && r.way.go, 'home'); assert.match(String(r.note), /sat lie in an earlier federation/);
  const d = await b.ask('deposit', { msat: '10000000' }); assert.equal(d.ok, false); assert.match(d.why, /lie in an earlier federation/); assert.equal((await b.ask('balance')).federation, OTHER_ID);
  const f = await b.ask('pocket.fund', { contract: s.contractHex, needMsat: '999999999000', session: 'ab'.repeat(32), order: 0 }); assert.equal(f.ok, false); assert.match(f.why, /Your wallet is in an earlier federation just now/); assert.equal(f.way && f.way.go, 'home');
});
test('#7202 H2 two tabs: after one went home, a deposit and a balance in the other are today\'s federation', async () => {
  const s = scene({ network: NETWORK_ID_TESTNET4 }), disk = storageOf(), make = globalThis.FED_CLIENT, asked = [], seed = '0b'.repeat(32);
  globalThis.FED_CLIENT = () => { const fed = globalThis.FED_ID, c = make(); return { ...c, async receive() { asked.push(fed); return JSON.stringify({ invoice: 'lntb-h2', operation_id: 'h2' }); }, }; };
  try {
    const one = await s.open(seed, { before: OTHER_FED }, NODES, disk); await opened(one.here()); const two = await s.open(seed, { before: OTHER_FED }, NODES, disk); await opened(two.here()); const three = await s.open(seed, { before: OTHER_FED }, NODES, disk); await opened(three.here());
    assert.equal((await two.here().ask('balance')).federation, OTHER_ID); const home = await one.here().ask('place', { go: 'home' }); assert.equal(home.ok, true, home.why);
    const today = toHex(s.contract.federationId), ask = () => two.here().ask('deposit', { msat: '10000000' }); let d = await ask(); for (let i = 0; i < 40 && d.restoring; i++) { await wait(100); d = await ask(); }   // the wallet it follows into is read first
    assert.equal(d.ok, true, d.why); assert.deepEqual(asked, [today], 'the invoice is today\'s federation\'s');
    assert.equal((await three.here().ask('balance')).federation, today);
  } finally { globalThis.FED_CLIENT = make; }
});
const twoTabs = async (seed, stub = () => {}) => {
  const s = scene({ network: NETWORK_ID_TESTNET4 }), disk = storageOf(), mine = inviteForGuardians(s.contract.federationId, [{ peer: 0, url: 'wss://guardian.example' }]); stub();
  s.S.names = OTHER_FED; const one = await s.open(seed, { before: mine }, NODES, disk); await opened(one.here()); const two = await s.open(seed, { before: mine }, NODES, disk); await opened(two.here());
  const at = toHex(s.contract.federationId); assert.equal((await one.here().ask('balance')).federation, at, 'one starts in E1'); assert.equal((await two.here().ask('balance')).federation, at, 'two starts in E1');
  return { s, disk, one, two, at, rows: () => disk.keys().filter((k) => k.startsWith('arena.wallet.due.')).length, places: () => { const k = disk.keys().find((x) => x.endsWith('.places')); return k ? JSON.parse(disk.getItem(k)) : {}; } };
};
test('#7202 H3 a stake being funded in the other tab is not stranded', async () => {
  const x = await twoTabs('0d'.repeat(32)), { s, one, two } = x; let open; const gate = new Promise((ok) => { open = ok; }); two.here();
  globalThis.COMMITTEE_WAITS = gate; const fund = two.ask('pocket.fund', { contract: s.contractHex, needMsat: '120000', session: 'ab'.repeat(32), order: 0, confirms: true }); await wait(300); const before = s.fed.sends.size;
  // the tap in tab one. A reply is posted to the window of that moment, so while both tabs are at work to both (the ids of tab one set apart first)
  const w2 = globalThis.window; one.here(); const w1 = globalThis.window; for (let i = 0; i < 4; i++) await one.ask('balance');
  s.fed.bal = 5_000_000n; const moving = one.ask('place', { go: 'home' });
  globalThis.window = { ...w2, parent: { postMessage: (m, o) => { w1.parent.postMessage(m, o); w2.parent.postMessage(m, o); } } };
  await wait(500); open(); const r = await fund, home = await moving; globalThis.COMMITTEE_WAITS = null; two.here();
  assert.equal(r.ok, true, r.why); assert.equal(s.fed.sends.size, before + 1, 'the stake left');
  assert.equal(home.ok, false, 'no move beside a stake on its way'); assert.match(home.why, /still on their way back/);
  assert.equal((await two.here().ask('balance')).federation, x.at, 'the notes belong to the federation the wallet is still in');
});
test('#7202 H3 a deposit tapped while a place to the earlier federation runs asks its invoice at today\'s federation', async () => {
  const asked = [], x = await atHome(asked), today = toHex(x.s.contract.federationId);
  try {
    x.s.fed.bal = 0n; x.issuing(); x.arm('balance'); const tap = x.a.ask('place', { go: OTHER_ID }); await wait(300); assert.ok(x.held.hit, 'the move is running');
    const ask = () => x.a.ask('deposit', { msat: '10000000' }), first = ask(); await wait(300); x.open(); const t = await tap; assert.equal(t.ok, true, t.why);
    let d = await first; assert.equal((await x.a.ask('balance')).federation, today, 'the deposit took the wallet home again');
    for (let i = 0; i < 40 && d.restoring; i++) { await wait(100); d = await ask(); }
    assert.equal(d.ok, true, d.why); assert.deepEqual(asked, [today], 'the invoice is today\'s federation\'s');
  } finally { x.done(); }
});
test('#7202 H3 two tabs: the way home tapped while the other tab\'s invoice is being made comes after it, never beside it', async () => {
  const s = scene({ network: NETWORK_ID_TESTNET4 }), disk = storageOf(), mine = inviteForGuardians(s.contract.federationId, [{ peer: 0, url: 'wss://guardian.example' }]), make = globalThis.FED_CLIENT, asked = [], seed = '1d'.repeat(32), at = toHex(s.contract.federationId);
  let open; const gate = new Promise((ok) => { open = ok; }); s.fed.word = () => new Promise(() => {});   // the invoice stays unpaid
  globalThis.FED_CLIENT = () => { const fed = globalThis.FED_ID, c = make(); return { ...c, async receive() { asked.push(fed); await gate; return JSON.stringify({ invoice: 'lntb-h3', operation: 'h3' }); } }; };
  try {
    const one = await s.open(seed, { before: mine }, NODES, disk); await opened(one.here()); const two = await s.open(seed, { before: mine }, NODES, disk); await opened(two.here());
    const ask = () => two.here().ask('deposit', { msat: '10000000' }); let deposit = ask(); await wait(300);
    for (let i = 0; i < 40 && !asked.length; i++) { assert.equal((await deposit).restoring, true); deposit = ask(); await wait(300); }
    assert.deepEqual(asked, [at], 'the invoice is being made');
    const key = disk.keys().find((k) => k.endsWith(`.${idOf(seed).slice(0, 16)}`) && String(disk.getItem(k)).startsWith('fed1')); s.S.names = OTHER_FED; disk.setItem(`${key}.next`, OTHER_FED);   // a new hand-over names another one
    const w2 = globalThis.window; one.here(); const w1 = globalThis.window; for (let i = 0; i < 4; i++) await one.ask('balance');   // the ids of tab one set apart from tab two's
    let tapped = null; const moving = one.ask('place', { go: 'home' }).then((r) => { tapped = r; return r; });
    globalThis.window = { ...w2, parent: { postMessage: (m, o) => { w1.parent.postMessage(m, o); w2.parent.postMessage(m, o); } } };
    await wait(700); assert.equal(tapped, null, 'no move beside an invoice being made'); open();
    const d = await deposit, home = await moving; assert.equal(d.ok, true, d.why); assert.deepEqual(asked, [at], 'noted where it was asked');
    assert.equal(home.ok, false, 'an open invoice holds the wallet'); assert.match(home.why, /open invoice/);
    assert.equal((await two.here().ask('balance')).federation, at);
  } finally { globalThis.FED_CLIENT = make; open(); }
});
test('#7202 H3 an ask that never ends lets the move go after 120 s, and its late answer is passed on', async () => {
  const x = await atHome(); x.s.fed.bal = 0n; x.issuing(); x.s.fed.notes.set('notes:1:x', 1000n); x.arm('receive');
  try {
    let got = null; const run = x.a.ask('receive', { ecash: 'notes:1:x' }).then((r) => { got = r; return r; }); await wait(300); assert.ok(x.held.hit, 'the ask is running');
    let tapped = null; const tap = x.a.ask('place', { go: OTHER_ID }).then((r) => { tapped = r; return r; }); await wait(1500); assert.equal(tapped, null, 'the move waits for the ask');
    shift += 120_000; const t = await tap; assert.equal(t.ok, true, t.why); assert.equal(got, null, 'the ask has not answered');
    x.open(); const r = await run; assert.equal(r.ok, true, r.why); assert.equal(r.why, undefined); assert.equal(x.s.fed.bal, 1000n, 'its own work ran to the end');
  } finally { x.open(); x.done(); }
});
test('#7202 H3 a refresh while an ask runs: the move still waits for it', async () => {
  const x = await atHome(); x.s.fed.bal = 0n; x.issuing(); x.arm('receive');
  try {
    const run = x.a.ask('receive', { ecash: 'notes:1:x' }); await wait(300); assert.ok(x.held.hit, 'the ask is running'); await x.a.pair(); await wait(100);
    let tapped = null; const tap = x.a.ask('place', { go: OTHER_ID }).then((r) => { tapped = r; return r; }); await wait(1500); assert.equal(tapped, null, 'the move waits for the ask');
    x.open(); await run; await tap;
  } finally { x.open(); x.done(); }
});
const keyOf = (disk, seed) => disk.keys().find((k) => k.endsWith(`.${idOf(seed).slice(0, 16)}`) && String(disk.getItem(k)).startsWith('fed1'));
const atHomeTwo = async (seed) => {   // two tabs in E1 whose invoice stays unpaid
  let make; const x = await twoTabs(seed, () => { make = globalThis.FED_CLIENT; globalThis.FED_CLIENT = () => ({ ...make(), async receive() { return JSON.stringify({ invoice: 'lntb-h4', operation: 'h4' }); } }); });
  x.s.fed.word = () => new Promise(() => {});
  return { ...x, seed, done: () => { globalThis.FED_CLIENT = make; } };
};
test('#7202 H4 a win collected by the tab left behind is shown somewhere', async () => {
  const x = await twoTabs('0c'.repeat(32)), { s, one, two } = x; const st = await s.stake(two.here()); s.fed.bal = 0n; await one.here().ask('balance');
  for (const k of x.disk.keys().filter((k) => /sent/.test(k) && !/due/.test(k))) x.disk.removeItem(k);
  const home = await one.here().ask('place', { go: 'home' }); assert.equal(home.ok, true, home.why);
  s.settle(st.mine, true); s.at(10 * MIN); await two.here().pass(); await two.pass(); assert.deepEqual(s.fed.paid, [PAYOUT], 'collected by tab two in E1');
  const b = await two.here().ask('balance'); assert.notEqual(b.federation, x.at, 'tab two followed');
  assert.equal(b.way && b.way.go, x.at, 'the way to the win'); assert.match(String(b.note), /earlier federation/);
});
test('#7202 H4 one tab leaves with 0 sat and an open round: note and way, back, collected, leaves again: no note', async () => {
  const s = scene({ network: NETWORK_ID_TESTNET4 }), disk = storageOf(), mine = inviteForGuardians(s.contract.federationId, [{ peer: 0, url: 'wss://guardian.example' }]), at = toHex(s.contract.federationId);
  s.S.names = OTHER_FED; const t = await s.open('0e'.repeat(32), { before: mine }, NODES, disk); await opened(t.here());
  const st = await s.stake(t.here()); s.fed.bal = 0n; for (const k of disk.keys().filter((k) => /sent/.test(k) && !/due/.test(k))) disk.removeItem(k);
  let r = await t.here().ask('place', { go: 'home' }); assert.equal(r.ok, true, r.why);
  await bal(t); let b = await t.here().ask('balance'); assert.equal(b.way && b.way.go, at); assert.match(String(b.note), /A round of yours was open in an earlier federation when you left\. What it owes you lands there/);
  r = await t.here().ask('place', { go: at }); assert.equal(r.ok, true, r.why); await bal(t);
  s.settle(st.mine, true); s.at(10 * MIN); for (let i = 0; i < 5 && !s.fed.paid.length; i++) await t.here().pass(); assert.deepEqual(s.fed.paid, [PAYOUT], 'collected there');
  for (const k of disk.keys().filter((k) => k.startsWith('arena.wallet.due.'))) disk.removeItem(k);   // the round's row has ended (frame-dues drops it once final)
  s.fed.bal = 0n; await t.here().ask('balance'); r = await t.here().ask('place', { go: 'home' }); assert.equal(r.ok, true, r.why);
  b = await t.here().ask('balance'); assert.doesNotMatch(String(b.note), /earlier federation/); assert.equal(b.way || null, null);
});
test('#7202 H4 a tab that follows with an invoice of its own open notes the federation as not read', async () => {
  const x = await atHomeTwo('1e'.repeat(32)), { s, disk, two, at, seed } = x;
  disk.removeItem(`${keyOf(disk, seed)}.next`); const ask = () => two.here().ask('deposit', { msat: '10000000' }); let d = await ask(); for (let i = 0; i < 40 && d.restoring; i++) { await wait(100); d = await ask(); }
  assert.equal(d.ok, true, d.why); s.fed.bal = 0n;
  disk.setItem(keyOf(disk, seed), OTHER_FED);   // as a tab moving the wallet writes it
  const b = await two.here().ask('balance'); assert.notEqual(b.federation, at, 'it followed');
  assert.equal(x.places()[at] && x.places()[at].sat, null, 'the invoice may still be paid'); x.done();
});
test('#7202 H4 holds of the balance ask are read before a stale tab follows', async () => {
  const x = await twoTabs('1f'.repeat(32)), { disk, two, at } = x; await two.here().ask('balance');
  disk.setItem(keyOf(disk, '1f'.repeat(32)), OTHER_FED);
  assert.equal((await two.here().ask('balance', { holds: [at] })).federation, at, 'the lobby holds sats of it: the tab stays');
  await two.here().ask('balance', { holds: [] }); await bal(two); assert.equal((await two.here().ask('balance')).federation, OTHER_ID, 'holds nothing: it follows');
});
test('#7202 H4 a sent row of another federation: nothing asked there, the way back open, and there it comes back once', async () => {
  let make; const got = []; const x = await twoTabs('2e'.repeat(32), () => { make = globalThis.FED_CLIENT; globalThis.FED_CLIENT = () => { const fed = globalThis.FED_ID, c = make(); return { ...c, async receiveEcash(e) { got.push(fed); return c.receiveEcash(e); } }; }; });
  const { s, disk, two, at } = x; try {
    two.here(); const f = await two.ask('pocket.fund', { contract: s.contractHex, needMsat: '120000', session: 'ab'.repeat(32), order: 0, confirms: true }); assert.equal(f.ok, true, f.why);
    const rows = () => disk.keys().filter((k) => k.startsWith('arena.wallet.sent.')); assert.equal(JSON.parse(disk.getItem(rows()[0])).fed, at);
    s.fed.notes.set(f.ecash, 120_000n); disk.setItem(keyOf(disk, '2e'.repeat(32)), OTHER_FED);
    await bal(two); s.at(10 * MIN); await two.here().pass(); await two.pass(); assert.deepEqual([got, rows().length], [[], 1], 'not asked there, the row stays');
    assert.equal(x.places()[at].sat, null, 'noted with the notes on their way');
    const b = await two.here().ask('place', { go: at }); assert.equal(b.ok, true, b.why); await bal(two);
    for (let i = 0; i < 20 && rows().length; i++) { await two.here().pass(); await two.pass(); await wait(100); }
    assert.deepEqual([got, rows().length], [[at], 0], 'taken back once, in E1');
  } finally { globalThis.FED_CLIENT = make; }
});
for (const [ask, seed] of [['pocket.return', '3c'], ['receive', '3e']]) test(`#7202 H5 a: change after pocket.taken (${ask}): not given to the other federation, taken in its own`, async () => {
  let make; const got = []; const x = await twoTabs(seed.repeat(32), () => { make = globalThis.FED_CLIENT; globalThis.FED_CLIENT = () => { const fed = globalThis.FED_ID, c = make(); return { ...c, async receiveEcash(e) { got.push(fed); return c.receiveEcash(e); } }; }; });
  const { s, disk, two, at } = x; try {
    two.here(); const f = await s.fund(two); assert.equal(f.ok, true, f.why); const session = 'ab'.repeat(32), back = () => two.here().ask(ask, { round: s.ridHex, ecash: f.ecash, session, order: 0 });
    const tk = await two.ask('pocket.taken', { round: s.ridHex, session, order: 0 }); assert.equal(tk.ok, true, tk.why); s.fed.notes.set(f.ecash, 120_000n);
    disk.setItem(keyOf(disk, seed.repeat(32)), OTHER_FED); await bal(two); const no = await back();
    assert.equal(no.ok, false); assert.match(no.why, /federation your wallet was in before/); assert.deepEqual(got, [], 'receiveEcash not called');
    assert.equal((await two.ask('pockets')).pockets[0].state, 'funded', 'the pocket stands as it was');
    const b = await two.here().ask('place', { go: at }); assert.equal(b.ok, true, b.why); await bal(two);
    const yes = await back(); assert.equal(yes.ok, true, yes.why); assert.deepEqual(got, [at], 'taken in its own federation');
    assert.equal((await two.ask('pockets')).pockets[0].state, 'returned');
  } finally { globalThis.FED_CLIENT = make; }
});
for (const [waited, paid] of [[30_000, false], [5_000, true]]) test(`#7202 H5 b: a stake that waited ${waited / 1000} s behind a move ${paid ? 'goes through' : 'is refused, nothing is paid'}`, async () => {
  const s = scene(), a = await s.open(); await opened(a.here()); let free; const move = navigator.locks.request(`arena-wallet-place-${idOf(SEED).slice(0, 16)}`, { mode: 'exclusive' }, () => new Promise((ok) => { free = ok; }));
  await wait(50); let said = null; const got = s.fund(a).then((r) => { said = r; return r; }); await wait(300); const early = said; shift += waited; free(); await move; const r = await got;
  assert.equal(early, null, 'it waited for the move'); const rows = s.local.keys().filter((k) => k.startsWith('arena.wallet.sent.')), pockets = (await a.ask('pockets')).pockets;
  assert.equal(r.ok, paid, r.why);
  if (paid) assert.deepEqual([s.fed.sends.size, rows.length, pockets.length], [1, 1, 1]);
  else { assert.equal(r.why, 'your wallet took too long for this round: nothing was paid. Try again'); assert.deepEqual([r.ecash, s.fed.sends.size, rows.length, pockets.length], [undefined, 0, 0, 0]); }
});
test('#7202 H5 c: a round lost while he plays elsewhere: the words say it was open when he left, also 30 days later', async () => {
  const s = scene({ network: NETWORK_ID_TESTNET4 }), disk = storageOf(), mine = inviteForGuardians(s.contract.federationId, [{ peer: 0, url: 'wss://guardian.example' }]), at = toHex(s.contract.federationId);
  s.S.names = OTHER_FED; const t = await s.open('0e'.repeat(32), { before: mine }, NODES, disk); await opened(t.here());
  const st = await s.stake(t.here()); s.fed.bal = 0n; for (const k of disk.keys().filter((k) => /sent/.test(k) && !/due/.test(k))) disk.removeItem(k);
  const r = await t.here().ask('place', { go: 'home' }); assert.equal(r.ok, true, r.why); await bal(t); s.fed.bal = 5_000_000n;
  s.settle('02' + 'ac'.repeat(32), true); s.at(30 * DAY); for (let i = 0; i < 3; i++) await t.here().pass();
  const note = String((await t.here().ask('balance')).note); assert.match(note, /A round of yours was open in an earlier federation when you left\. What it owes you lands there/); assert.doesNotMatch(note, /not settled yet/);
});
test('#7202 H5 d: a move the player asks for while a pass is at its end does not wait until that pass gives up', async () => {
  const { s, home, b, at, pass } = await farAway(); await pass(); assert.equal(await at(), home); await pass(); assert.deepEqual(s.fed.paid, [PAYOUT]); s.fed.bal = 0n;   // empty: this pass ends in a move of its own
  const L = navigator.locks, was = L.request.bind(L); let queued = 0; L.request = (n, o, f) => { if (String(n).startsWith('arena-wallet-place') && o.mode === 'exclusive') queued += 1; return was(n, o, f); };
  try {
    const ran = b.pass(), t = await Promise.race([b.ask('place', { go: 'home' }), wait(10000).then(() => 'still waiting')]); await ran;
    assert.notEqual(t, 'still waiting'); assert.equal(t.ok, true, t.why); assert.ok(queued > 1, 'the pass asked for the place as well'); assert.equal(await at(), OTHER_ID);
  } finally { L.request = was; }
});
test('#7202 H5 d: a pass after one whose own move failed runs as before, and that one moves the wallet', async () => {
  const { s, home, at, pass } = await farAway(); await pass(); assert.equal(await at(), home); await pass(); s.fed.bal = 0n; const L = navigator.locks, was = L.request.bind(L); let failed = 0;
  L.request = (n, o, f) => (String(n).startsWith('arena-wallet-place') && o.mode === 'exclusive' ? (failed += 1, Promise.reject(new Error('no lock'))) : was(n, o, f));
  try { await pass(); } finally { L.request = was; }
  assert.ok(failed, 'its move failed'); assert.equal(await at(), home); await pass(); assert.equal(await at(), OTHER_ID);
});

// kanban #7202: the wallet's own move waits on a lookup that never answers, and the player taps the way home: the wallet in today's federation collects by itself as before
test('#7202 a federation that stops answering during the wallet\'s own move: after the way home the frame collects by itself, without a reload', async () => {
  const s = scene(); s.S.names = inviteForGuardians(fromHex('11'.repeat(32)), [{ peer: 0, url: 'wss://guardian.example' }]);
  const old = await s.open(); await old.ask('earlier'); await old.pass(); await old.pass(); delete s.S.names;   // the wallet's copy is an earlier federation's; the look for earlier rounds is done
  s.fed.bal = 50_000n; s.fed.silent = true;
  const a = await s.open();
  for (let i = 0; i < 100 && !s.fed.asked; i++) await wait(50);
  assert.ok(s.fed.asked > 0, 'the move reads what lies there, and gets no answer');
  const went = await a.ask('place', { go: 'home' }); assert.equal(went.ok, true, went.why);
  s.fed.silent = false; s.fed.bal = START; await wait(250);
  const { mine } = await s.stake(a), base = s.fed.bal; s.settle(mine, true); s.at(10 * MIN);
  await a.pass(); await a.pass();
  assert.deepEqual([s.fed.bal - base >= PAYOUT, s.fed.paid], [true, [PAYOUT]], 'collected by the 60 s timer');
});

// kanban #7202: the time a stake may take to leave counts from the moment the lobby asked, not from when the wallet was ready: the lobby gives up after 90 s
test('#7202 a stake that waited for its turn and for the wallet\'s check, then for the seats, does not leave after the lobby gave up', async () => {
  const s = scene(), a = await s.open(); await a.pass();
  const slow = async (before, seats) => {
    globalThis.COMMITTEE_WAITS = { then: (ok) => { shift += seats; ok(); } };
    const asked = s.fund(a); shift += before;   // `before`: the place held, then the wallet's check
    try { return await asked; } finally { globalThis.COMMITTEE_WAITS = undefined; }
  };
  for (const [before, seats] of [[34_000, 58_000], [24_000, 40_000]]) {
    const no = await slow(before, seats); assert.equal(no.ok, false, `${before} ms before and ${seats} ms for the seats`); assert.match(no.why, /too long.*nothing was paid/);
    assert.equal(s.fed.sends.size, 0); assert.equal(s.fed.bal, START);
  }
  const ok = await slow(5_000, 40_000); assert.equal(ok.ok, true, ok.why);   // in time: it is paid
});

test('#7436 the stake came in, the pot is refused by the guardians: payoutTaken stays false', async () => {
  const s = scene();
  const make = globalThis.FED_CLIENT; globalThis.FED_CLIENT = () => { const c = make(), r = c.refund.bind(c); c.refund = async (tx, ...x) => (tx === PAY_TX ? JSON.stringify({ accepted: false, stored_before: { contract_id: null, blocks_left: 0 }, error: 'try again' }) : r(tx, ...x)); return c; };
  const a = await s.open(), { mine } = await s.stake(a); s.settle(mine, true); s.S.handed = true; s.at(10 * MIN);
  const b = await s.open(); const out = [];
  for (let i = 0; i < 2; i++) { const g = await b.ask('collect', { contract: s.contractHex, order: 0 }); out.push([g.ok, g.collected, g.final, g.stakeOpen, g.payoutTaken, g.paid && g.paid.payoutMsat, g.why]); }
  assert.ok(!s.fed.paid.includes(PAYOUT)); assert.deepEqual(out.map((x) => x[4]), [false, false]);
});

test('#7436 another order of this round was won and collected (its ledger row), the pot of this order is refused: payoutTaken stays false', async () => {
  const s = scene();
  const make = globalThis.FED_CLIENT; globalThis.FED_CLIENT = () => { const c = make(), r = c.refund.bind(c); c.refund = async (tx, ...x) => (tx === PAY_TX ? JSON.stringify({ accepted: false, stored_before: { contract_id: null, blocks_left: 0 }, error: 'try again' }) : r(tx, ...x)); return c; };
  const a = await s.open(), { mine } = await s.stake(a); s.settle(mine, true); s.S.handed = true; s.at(10 * MIN);
  s.local.setItem(PL.ledgerKey((await import('../../arena-protocol/src/contracts.js')).decodeRoundContract(fromHex(s.contractHex)).federationId), JSON.stringify([{ atMs: 1, kind: 'winnings', msat: '190000', round: s.ridHex }]));
  const b = await s.open(); const out = [];
  for (let i = 0; i < 2; i++) { const g = await b.ask('collect', { contract: s.contractHex, order: 0 }); out.push([g.ok, g.collected, g.final, g.stakeOpen, g.payoutTaken, g.paid && g.paid.payoutMsat, g.why]); }
  assert.ok(!s.fed.paid.includes(PAYOUT)); assert.deepEqual(out.map((x) => x[4]), [false, false]);
});
