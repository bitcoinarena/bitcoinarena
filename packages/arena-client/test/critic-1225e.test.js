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
import { identitySecretFor, playerSecretFor } from '../../arena-protocol/src/player-key.js';
import { pageCurve } from '../src/page-curve.js';
import { dealHandout, encodeHandout } from '../../arena-protocol/src/handout.js';
import { WALLET_FRAME_PROTO, sealWallet, walletFrameClient } from '../src/wallet-frame.js';
import { pocketLobby, startPocketLobby, keepPocketSeed } from '../src/pocket-lobby.js';
import { encodeRoundContract, roundId } from '../../arena-protocol/src/contracts.js';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';
import { NETWORK_ID_TESTNET4 } from '../../arena-protocol/src/genesis-ids.js';
import { identityBoundDigest } from '../../arena-protocol/src/identity-proof.js';
import { settledListDigest } from '../../arena-protocol/src/settled-list.js';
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
writeFileSync(join(dir, 'blwp_lock_client.js'), 'export const LockClient = { join: async (i, f, k, st) => { globalThis.FED_ID = f; globalThis.FED_JOINED = (globalThis.FED_JOINED || 0) + 1; if (globalThis.FED_STORE) st.put("aa", "01"); await globalThis.FED_JOINING; return globalThis.FED_CLIENT(); }, recover: async (i, f, k, st) => { globalThis.FED_ID = f; st.put("2f", "c0"); st.put("31", "00"); globalThis.FED_RECOVERED = (globalThis.FED_RECOVERED || 0) + 1; await globalThis.FED_RESTORED; return globalThis.FED_CLIENT(); }, lockAllowanceMsat: () => "0" };');
writeFileSync(join(dir, 'package.json'), '{"type":"module"}');
let tabs = 0;
const WK = 'ee'.repeat(32), disk = new Map();
// this browser's IndexedDB, as remember-login.js idbKv uses it
const idb = { open: (name) => { const q = {}, s = disk.get(name) || disk.set(name, new Map()).get(name); setTimeout(() => { q.result = { close() {}, transaction: () => { const t = { objectStore: () => ({ get: (k) => ({ result: s.get(k) }), put: (v, k) => { s.set(k, v); return {}; }, delete: (k) => { s.delete(k); return {}; } }) }; setTimeout(() => t.oncomplete(), 0); return t; } }; q.onsuccess(); }, 0); return q; } };

// ONE PLAYER, ONE ROUND: its seats, its federation, the frame's storage at the login origin
let seriesIndex = 3;
function scene({ named = true, network = null, series = false } = {}) {
  shift = 0; disk.clear(); globalThis.indexedDB = undefined; globalThis.FED_RESTORED = null; const t0 = Date.now(), local = storageOf();
  const contract = { ...contractFor(SEATS.map((s) => s.pk), 600000n, ['http://x']), protocolVersion: 42, stakeMsat: STAKE, entryCloseMs: BigInt(t0 + 5 * MIN), ...(network ? { networkId: network } : {}), ...(series ? { seriesId: new Uint8Array(32).fill(0x33), roundIndex: seriesIndex += 1 } : {}) };
  const rid = roundId(contract), ridHex = toHex(rid), contractHex = toHex(encodeRoundContract(contract)), bytes = encodeRoundContract(contract);
  const fed = { bal: START, held: new Map(), paid: [], notes: new Map(), sends: new Map(), taken: new Set() }, block = () => 1000 + Math.floor((Date.now() - t0) / (10 * MIN)), S = { settled: null, lock: null, asked: 0 };
  const stored = (tx, i) => { if (fed.down) throw new Error('no guardian answered'); const h = fed.held.get(`${tx}:${i}`); return h ? { contract_id: h.id, blocks_left: Math.max(0, h.until - block()) } : null; };
  globalThis.FED_CLIENT = () => ({
    async balanceMsat() { return String(fed.bal); }, async withdrawableMsat() { return String(fed.stuck ? 0 : fed.bal); }, async issuingDetail() { return '[]'; },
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
    const u = new URL(String(url)), i = NODES.findIndex((n) => n.endpoint === u.origin); S.asked += 1; if (i < 0 || S.down) throw new TypeError('Failed to fetch');
    if (u.pathname === '/pocket-ticket') { if (S.slow) { shift += S.slow; S.slow = 0; } const got = pocketTicketAsk(JSON.parse(init.body), { round: doors[i], censusFor: () => ({ ok: true, entries: [{ pubkey: SEATS[0].pk, bondSats: 5000n }] }), sign: (d) => schnorr.sign(d, SEATS[i].sk) }); return json(got.status, got.body); }
    if (u.pathname === '/lock-settlement') return json(200, S.settled ? { state: 'ACCEPTED', txid: PAY_TX, moved: { payouts: S.settled } } : { state: 'NONE' });
    // a round whose seats took no entry (`S.refuses`: 'round', refused as a whole, or 'entry', still offered): server.js POST /refused-lock and its forfeit
    if (S.refuses) { const back = S.refuses === 'round' || Date.now() >= t0 + 5 * MIN + 120000;
      if (u.pathname === '/refused-lock') { S.returns = (S.returns || 0) + 1; if (!back) return json(409, 'its entries are not closed long enough'); S.kept = true; return json(201, 'kept for its return'); }
      if (u.pathname === '/stake-lock') return json(200, S.kept ? [S.lock] : []);
      if (u.pathname === '/forfeit' && S.kept) return json(200, { signature: toHex(schnorr.sign(fromHex('c0'.repeat(32)), SEATS[1].sk)), contractId: 'c0'.repeat(32), claimPk: toHex(Uint8Array.from([2, ...SEATS[1].pk])) }); }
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
    tab.told = told; tab.pass = async () => { const n = tab.passes.length, was = globalThis.setInterval; globalThis.setInterval = caught; for (const f of [...tab.passes]) f(); await wait(250); globalThis.setInterval = was; if (tab.passes.length > n) tab.passes.splice(0, n); };   // a frame that started again in it (#7202) runs its new pass from here on
    if (handed && handed.now) return tab;   // its passes are still caught here
    await wait(250); globalThis.setInterval = realEvery; return tab;
  };
  const rows = () => local.keys().filter((k) => k.includes(ridHex));
  // the paid entry, as the lobby makes it: the pocket funded, its lock made under the frame's key and handed over
  const stake = async (tab, hand = true, feeMsat = 0n) => {
    const got = await tab.ask('pocket.fund', { contract: contractHex, needMsat: '120000', session: 'ab'.repeat(32), order: 0 }); assert.equal(got.ok, true, got.why); fed.notes.delete(got.ecash);   // the lobby's from here on
    const pk = fromHex(got.player), refundPk = refundKeyOf(pk), nine = new Uint8Array(32).fill(9), dealt = await dealHandout({ preimage: nine, signerNodes: contract.nodes, roundId: rid, playerPubkey: pk, ephemeralSecret: nine, ephemeralPubkey: pageCurve.pointX(nine), coefficients: [5n, 6n, 7n, 8n], needed: 5, curve: pageCurve });
    const lock = { outpoint: { txid: fromHex(LOCK_TX), outIdx: 0n }, fields: { paymentImage: { kind: 'point', bytes: dealt.handout.commitments[0] }, amountMsat: STAKE, claimPk: Uint8Array.from([2, ...SEATS[1].pk]), refundPk, expiration: block() + 144 } };
    if (feeMsat) { lock.feeLock = { preimage: nine, outpoint: { txid: fromHex(LOCK_TX), outIdx: 1n }, fields: { ...lock.fields, amountMsat: feeMsat } }; fed.held.set(`${LOCK_TX}:1`, { id: 'c1'.repeat(32), msat: feeMsat, until: block() + 144 }); }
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

const keepingRelay = () => { const kept = new Map(), R = { silent: false, kept, asked: 0 };
  R.Socket = class extends EventTarget { constructor() { super(); setTimeout(() => this.onopen && this.onopen(), 0); } close() {}
    send(t) { if (R.silent) return; const m = JSON.parse(t), say = (x) => setTimeout(() => this.onmessage && this.onmessage({ data: JSON.stringify(x) }), 0); if (m[0] === 'EVENT') { const e = m[1], k = e.pubkey + e.tags[0][1], was = kept.get(k); if (!was || e.created_at > was.created_at) kept.set(k, e); say(['OK', e.id, true, '']); } else { R.asked++; for (const e of kept.values()) if (m[2].authors.includes(e.pubkey) && m[2]['#d'].includes(e.tags[0][1])) say(['EVENT', m[1], e]); say(['EOSE', m[1]]); } } }; return R; };
const withRelay = async (f) => { const old = globalThis.WebSocket, R = keepingRelay(); globalThis.WebSocket = R.Socket; try { await f(R); } finally { globalThis.WebSocket = old; } };
const bal = async (t) => { let b; for (let i = 0; i < 200; i++) { b = await t.here().ask('balance'); if (b.ok) return b.mainMsat; await wait(50); } return b.why; };
const useAt = async (s, tab) => { tab.here(); s.fed.notes.set(`gift${s.fed.notes.size}`, 5000n); assert.equal((await tab.ask('receive', { ecash: `gift${s.fed.notes.size - 1}` })).ok, true); await wait(200); };
const readsAtOpen = async (s, disk) => { const n = globalThis.FED_RECOVERED; await bal(await s.open(SEED, null, NODES, disk)); await wait(250); return globalThis.FED_RECOVERED - n; };
const pair = async () => { const s = scene(), one = storageOf(), two = storageOf(), a = await s.open(SEED, null, NODES, one); await bal(a); await wait(150); const b = await s.open(SEED, null, NODES, two); await bal(b); await wait(250); return { s, one, two, a, b }; };
import { usedMarks, pocketWord, pointKeys, POINT_KIND } from '../src/wallet-point.js';
import { pocketForWallet, handoverWallet } from '../src/verify-pocket.js';
import { signEvent } from '../src/nwc.js';
import { taggedHash } from '../../arena-protocol/src/hash.js';
test('RED? one ask of the relay with no answer: an old wallet in Safari is not put on a pocket', () => {
  assert.equal(pocketForWallet({ word: 'new-chrome', made: false, runs: false, chromium: false, relay: null }), false, 'and arena.login.pocket.<print> = 1 plus the word at the relay keep it there');
});
test('RED? a relay that answers after 3.5 s (a slow line): "none" is heard', async () => {
  const S = class extends EventTarget { constructor() { super(); setTimeout(() => this.onopen && this.onopen(), 0); } close() {} send(t) { const m = JSON.parse(t); setTimeout(() => this.onmessage && this.onmessage({ data: JSON.stringify(['EOSE', m[1]]) }), 3500); } };
  assert.equal(await pocketWord({ curve: pageCurve, WebSocketImpl: S }).says(fromHex(SEED)), 'none');
});
// a relay that serves whatever is put in `events`, whoever asks
const serving = (events) => class extends EventTarget { constructor() { super(); setTimeout(() => this.onopen && this.onopen(), 0); } close() {} send(t) { const m = JSON.parse(t), say = (x) => setTimeout(() => this.onmessage && this.onmessage({ data: JSON.stringify(x) }), 0); if (m[0] === 'REQ') { for (const e of events) say(['EVENT', m[1], e]); say(['EOSE', m[1]]); } else { events.push(m[1]); say(['OK', m[1].id, true, '']); } } };
test('control: nobody without the seed writes the word: a stranger\'s own record, the true one with another key\'s signature, one of another wallet', async () => {
  const mine = [], other = [], seed = fromHex(SEED), w = (ev, s = seed) => pocketWord({ curve: pageCurve, WebSocketImpl: serving(ev) }).says(s); await pocketWord({ curve: pageCurve, WebSocketImpl: serving(mine) }).tell(seed); await pocketWord({ curve: pageCurve, WebSocketImpl: serving(other) }).tell(fromHex(OTHER));
  assert.equal(await w(mine), 'runs'); assert.equal(await w(other), 'none'); const e = mine[0];
  assert.equal(await w([{ ...e, pubkey: other[0].pubkey }]), 'none'); assert.equal(await w([{ ...e, sig: other[0].sig }]), 'none'); assert.equal(await w([{ ...other[0], tags: e.tags }]), 'none'); assert.equal(await w([{ ...other[0], pubkey: e.pubkey }]), 'none');
});
test('RED? a record under the wallet\'s own key that does not open (cut short, a later format) is no "none"', async () => {
  const seed = fromHex(SEED), ev = []; await pocketWord({ curve: pageCurve, WebSocketImpl: serving(ev) }).tell(seed);
  const k = pointKeys(taggedHash('ARENA/v1/WalletOnPocket', seed), pageCurve), bad = await signEvent({ kind: POINT_KIND, tags: ev[0].tags, content: 'AAAA', now: () => Date.now() + 5000, secret: k.sign, curve: pageCurve }); assert.equal(bad.pubkey, ev[0].pubkey);
  assert.notEqual(await pocketWord({ curve: pageCurve, WebSocketImpl: serving([bad]) }).says(seed), 'none', 'the seed would go to the node');
});

