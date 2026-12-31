// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// The shared set-up of the frame-dues-*.test.js files (kanban #8064: one file did not finish inside the test limit).
// WHAT A POCKET ROUND PAYS IS COLLECTED BY THE WALLET FRAME ITSELF: the stake made, the lobby's tab closed, the lobby opened again after ten minutes or three days - with
// nobody asking, the money of a won, a lost and a VOID round arrives once and the frame's row goes. The frame's own page (wallet-page.js) against stand-in seats and a
// stand-in federation that pays every contract out once.
import { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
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
import { settledListDigest } from '../../arena-protocol/src/settled-list.js';
import { refundKeyOf, lockFieldsToJson, lockFieldsFromJson } from '../../arena-protocol/src/stake-lock.js';
import { returnAskDigest } from '../../arena-protocol/src/return-ask.js';
import { inviteForGuardians } from '../../arena-node/src/invite.js';
import { pocketTicketAsk } from '../../arena-node/src/pocket-door.js';
import { openStore } from '../../arena-node/src/store.js';
import { Round } from '../../arena-node/src/round.js';
import { contractFor } from '../../arena-node/test/window-fixture.js';

// `shift`, the test clock's offset, is a global: cases in the test files move it, and an imported name cannot be assigned
const MIN = 60_000, DAY = 86_400_000, SEATS = [1, 2, 3, 4, 5, 6, 7].map((n) => { const sk = new Uint8Array(32).fill(n); return { sk, pk: schnorr.getPublicKey(sk), hex: toHex(schnorr.getPublicKey(sk)) }; });
const NODES = SEATS.map((s, i) => ({ node: s.hex, endpoint: `https://seat${i + 1}.example` })), SEAT1 = NODES[0].endpoint, LOGIN = 'https://arena-verify.github.io';
const LOCK_TX = 'cd'.repeat(32), OTHER = '08'.repeat(32), PAY_TX = 'ef'.repeat(32), SEED = '09'.repeat(32), START = 3_000_000n, STAKE = 100_000n, PAYOUT = 190_000n;
const wait = (ms) => new Promise((ok) => setTimeout(ok, ms));
// a wallet just opened first asks the relay and reads itself back; until that is through it pays nothing and names no federation. Waited for by its own word, not by a time
const whenRead = async (tab) => { for (let i = 0; i < 1000; i++) { if (!(await tab.ask('hello')).restoring) return tab; await wait(20); } return assert.fail('the wallet was never read back'); };
const storageOf = () => { const m = new Map(); return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => { m.set(k, String(v)); }, removeItem: (k) => { m.delete(k); }, key: (i) => [...m.keys()][i] ?? null, get length() { return m.size; }, keys: () => [...m.keys()] }; };
const realNow = Date.now.bind(Date); globalThis.shift = 0; Date.now = () => realNow() + shift;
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

// kanban #5414: THE FRAME RUNS THE ACCOUNT THAT IS SIGNED IN NOW
const idOf = (seed) => toHex(pageCurve.pointX(identitySecretFor(fromHex(seed))));

// kanban #5414: NOTES THE FEDERATION REFUSES ARE NOT A STAKE
const take = (s) => async (e) => { const was = s.fed.notes.delete(e); return { state: was ? 'Success' : 'Rejected' }; };

// kanban #5414: A LOCK THE FRAME NEVER HEARD OF, AND A ROW NOT DROPPED ON ONE SEAT'S WORD
const reopened = (s, tab, vault) => { const session = storageOf(); keepPocketSeed(session); vault.setItem('arena.wallet.frame', `${LOGIN}/wallet.html`); vault.setItem('arena.wallet.login', `${LOGIN}/verify.html`);
  const p = startPocketLobby({ win: {}, doc: {}, session, local: vault, mount: () => ({ client: tab.client(), state: { paired: true }, ready: Promise.resolve() }) }); p.stop(); return wait(150); };

// kanban #6019: A WALLET MADE JUST NOW IS OPENED WITHOUT READING THE FEDERATION'S HISTORY - and in any doubt it is read
const opens = async (f) => { const r = globalThis.FED_RECOVERED || 0, j = globalThis.FED_JOINED || 0, out = await f(); return { out, read: (globalThis.FED_RECOVERED || 0) - r, joined: (globalThis.FED_JOINED || 0) - j }; };
const withStore = (f) => async () => { globalThis.indexedDB = idb; globalThis.FED_STORE = true; try { await f(); } finally { globalThis.FED_STORE = false; } };
const full = async (of, prep = () => {}) => { const { DUE_ROWS_MAX, DUE_PREFIX, frameDues } = await import('../src/frame-dues.js'), s = scene(), tab = await s.open(), rid = (i) => toHex(roundId(of(s, i))), dues = frameDues({ storage: s.local, player: idOf(SEED) });
  for (let i = 0; i < DUE_ROWS_MAX; i++) { assert.equal(dues.keep(rid(i), 0, toHex(encodeRoundContract(of(s, i)))), true); prep(s, i, rid(i)); } return { s, tab, dues, rid, has: (i) => s.local.getItem(`${DUE_PREFIX}${idOf(SEED).slice(0, 16)}.${rid(i)}.0`) !== null }; };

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

// kanban #6823: A LOCK CLIENT THAT BROKE. `restarts` this tab's sessionStorage, which outlives the frame's reload
const TRAP = () => new WebAssembly.RuntimeError('memory access out of bounds'), STOPPED = /^Your wallet stopped and is opening again\. Nothing is paid until it is open\.$/, AGAIN = /Your wallet could not be opened\. Please reload the page\.$/;
// (the reload the frame plans for minutes later holds no test run open)
const breaking = async (work) => withGlue(async (T) => { const restarts = storageOf(), plain = globalThis.setTimeout; globalThis.sessionStorage = restarts; globalThis.setTimeout = (f, ms, ...x) => { const t = plain(f, ms, ...x); if (ms > 5 * MIN) t.unref(); return t; };
  try { return await work(T, restarts); } finally { globalThis.setTimeout = plain; PL.shutWalletStores(null); globalThis.sessionStorage = undefined; } });
const opened = async (tab) => { for (let i = 0; i < 20; i++) { const b = await tab.ask('balance'); if (b.ok) return; await wait(50); } assert.fail('the wallet never opened'); };

// kanban #6902: A STAKE LOCKED AND THEN REFUSED BY THE SEATS, asked back by the lobby over the frame
const refusedRound = async (refuses, fee = null) => {
  const { framedRefused, collectFramedRound, framedHold } = await import('../src/pocket-lobby.js'), s = scene({ named: false }); s.S.fee = fee; let tab = await s.open(); await s.stake(tab); s.S.refuses = refuses;
  const asks = [], base = s.fed.bal, r = { contractHex: s.contractHex, order: 0, tries: 9, nextMs: Date.now() + 10 * MIN }, pocket = { collect: (contract, order, over) => { asks.push(shift); return tab.ask('collect', { contract, order, ...(over ? { over } : {}) }); } };
  return { s, asks, base, r, use: (t) => { tab = t; }, tick: () => collectFramedRound(pocket, r, { nowMs: Date.now() }), refused: () => framedRefused(r, Number(s.contract.entryCloseMs)), said: () => { const h = framedHold(r); return h.state === 'collected' ? h.stakeMsat + h.refundMsat : null; } };
};

const roundKeyOf = (s) => pageCurve.pointX(playerSecretFor(fromHex(SEED), fromHex(s.ridHex), 0));
// kanban #6892: THE FOUR STAKES OF THE STARVED ROUNDS (devnet 2026-12-22): 90,000 msat and their 10,000 msat fee lock, no settlement ever, no forfeit signed, the tab closed
const FEE = 10_000n;
const devices = async (s, end) => {   // the stake made in one browser; the second one is the same player with the same rows
  const one = await s.open(); await s.stake(one); const two = storageOf(); for (const k of s.local.keys()) two.setItem(k, s.local.getItem(k)); const base = s.fed.bal, other = await s.open(SEED, null, NODES, two); end(); const ask = (t) => t.here().ask('collect', { contract: s.contractHex, order: 0 });
  return { base, ask, one, other };
};

// kanban #6892: THE DEVICE IS LOST. A new browser, the same wallet, nothing of the round in it
const SAID = (tab) => async () => { for (let i = 0; i < 60; i++) { const r = await tab.ask('earlier'); assert.equal(r.ok, true, r.why); if (r.done && i > 1) return r.found; await wait(50); } assert.fail('the look never ended'); };
const lostDevice = async (end, series = false) => { const s = scene({ network: NETWORK_ID_TESTNET4, series }); await s.stake(await s.open(), true, FEE); end(s); const disk = storageOf(), b = await s.open(SEED, null, NODES, disk), base = s.fed.bal; return { s, disk, b, base, look: SAID(b) }; };

// kanban #7202: THE FEDERATION NEW MONEY GOES TO CHANGES FROM DAY TO DAY, THE WALLET DOES NOT
const OTHER_FED = inviteForGuardians(new Uint8Array(32).fill(0x5a), [{ peer: 0, url: 'wss://other.example' }]), OTHER_ID = '5a'.repeat(32);

// A BROWSER THAT NEVER HAD THE WALLET, HIS ROUND IN AN EARLIER FEDERATION (kanban #7202, #6892): `sat` lie in the federation of today
const farAway = async ({ sat = 0n, won = true } = {}) => {
  const s = scene({ network: NETWORK_ID_TESTNET4 }), home = toHex(s.contract.federationId); await s.stake(await s.open(), true); if (won) s.settle(toHex(refundKeyOf(roundKeyOf(s))), true); s.at(DAY); s.fed.bal = sat; s.S.names = OTHER_FED;
  const disk = storageOf(), asked = [], b = await s.open(SEED, { elsewhere: true }, NODES, disk); globalThis.FRAME_INVITE = async (c) => { asked.push(toHex(c.federationId)); return inviteForGuardians(c.federationId, [{ peer: 0, url: 'wss://guardian.example' }]); };
  globalThis.setInterval = (f, ms, ...a) => { if (ms === 60000) { b.passes.push(f); return 0; } return realEvery(f, ms, ...a); };   // it may start again outside a pass of the test
  const at = async () => (await (await whenRead(b)).ask('balance')).federation; assert.equal(await at(), OTHER_ID); await SAID(b)(); await wait(300); return { s, home, disk, b, asked, at, pass: async () => { await b.pass(); await wait(250); await whenRead(b); } };
};

// kanban #7593, #5414: EVERY PLACE KEEPS A COPY OF THE WALLET; one that was not the last to be used is read on before its number is said
const keepingRelay = () => { const kept = new Map(), R = { silent: false, kept, asked: 0 };
  R.Socket = class extends EventTarget { constructor() { super(); setTimeout(() => this.onopen && this.onopen(), 0); } close() {}
    send(t) { if (R.silent) return; const m = JSON.parse(t), say = (x) => setTimeout(() => this.onmessage && this.onmessage({ data: JSON.stringify(x) }), 0); if (m[0] === 'EVENT') { const e = m[1], k = e.pubkey + e.tags[0][1], was = kept.get(k); if (!was || e.created_at > was.created_at) kept.set(k, e); say(['OK', e.id, true, '']); } else { R.asked++; for (const e of kept.values()) if (m[2].authors.includes(e.pubkey) && m[2]['#d'].includes(e.tags[0][1])) say(['EVENT', m[1], e]); say(['EOSE', m[1]]); } } }; return R; };
const withRelay = async (f) => { const old = globalThis.WebSocket, R = keepingRelay(); globalThis.WebSocket = R.Socket; try { await f(R); } finally { globalThis.WebSocket = old; } };
const bal = async (t) => { let b; for (let i = 0; i < 200; i++) { b = await t.here().ask('balance'); if (b.ok) return b.mainMsat; await wait(50); } return b.why; };
// kanban #5414 (critic 2026-12-25): what one copy did is heard of by the others, whichever of them is used next, and nobody can follow a player's rounds by it
const useAt = async (s, tab) => { tab.here(); s.fed.notes.set(`gift${s.fed.notes.size}`, 5000n); assert.equal((await tab.ask('receive', { ecash: `gift${s.fed.notes.size - 1}` })).ok, true); await wait(200); };
const readsAtOpen = async (s, disk) => { const n = globalThis.FED_RECOVERED; await bal(await s.open(SEED, null, NODES, disk)); await wait(250); return globalThis.FED_RECOVERED - n; };
const pair = async () => { const s = scene(), one = storageOf(), two = storageOf(), a = await s.open(SEED, null, NODES, one); await bal(a); await wait(150); const b = await s.open(SEED, null, NODES, two); await bal(b); await wait(250); return { s, one, two, a, b }; };

// kanban #7307: A SECOND ORDER IN THE SAME WINDOW is an entry of its own: its own round key, ticket and pocket. One entry still gets one pocket
// a wallet just opened may still be reading itself back: it refuses with `restoring`, pays nothing, and is asked again
const fundWhenRead = async (t, args) => { for (;;) { const r = await t.ask('pocket.fund', args); if (!r.restoring) return r; await wait(20); } };

// ---- the ways between an earlier federation and today's (kanban #7202)
const alone = async (o) => { const x = await farAway({ ...o, sat: 5_000_000n }); assert.equal(await x.at(), OTHER_ID); return x; };
const dueRow = (x) => x.disk.keys().find((k) => k.startsWith('arena.wallet.due.'));
const addFar = (x, fill) => { const k = dueRow(x), r = JSON.parse(x.disk.getItem(k)), c = { ...x.s.contract, federationId: new Uint8Array(32).fill(fill) }, key = k.replace(x.s.ridHex, toHex(roundId(c))); x.disk.setItem(key, JSON.stringify({ ...r, contract: toHex(encodeRoundContract(c)) })); return key; };
const last = (x, k) => { const v = x.disk.getItem(k); x.disk.removeItem(k); x.disk.setItem(k, v); };
const there = async () => { const x = await alone(); x.s.fed.bal = 0n; await x.pass(); await x.pass(); assert.deepEqual([await x.at(), x.s.fed.paid], [x.home, [PAYOUT]]); return x; };
const NOTE = async (x) => String((await x.b.ask('balance')).note);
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
const twoTabs = async (seed, stub = () => {}) => {
  const s = scene({ network: NETWORK_ID_TESTNET4 }), disk = storageOf(), mine = inviteForGuardians(s.contract.federationId, [{ peer: 0, url: 'wss://guardian.example' }]); stub();
  s.S.names = OTHER_FED; const one = await s.open(seed, { before: mine }, NODES, disk); await opened(one.here()); const two = await s.open(seed, { before: mine }, NODES, disk); await opened(two.here());
  const at = toHex(s.contract.federationId); assert.equal((await one.here().ask('balance')).federation, at, 'one starts in E1'); assert.equal((await two.here().ask('balance')).federation, at, 'two starts in E1');
  return { s, disk, one, two, at, rows: () => disk.keys().filter((k) => k.startsWith('arena.wallet.due.')).length, places: () => { const k = disk.keys().find((x) => x.endsWith('.places')); return k ? JSON.parse(disk.getItem(k)) : {}; } };
};
const keyOf = (disk, seed) => disk.keys().find((k) => k.endsWith(`.${idOf(seed).slice(0, 16)}`) && String(disk.getItem(k)).startsWith('fed1'));

export {
  MIN, DAY, SEATS, NODES, SEAT1, LOGIN, LOCK_TX, OTHER, PAY_TX, SEED, START, STAKE, PAYOUT, wait, whenRead, storageOf, realNow, minutes, dir, tabs, WK,
  disk, idb, scene, idOf, take, reopened, opens, withStore, full, withGlue, TRAP, STOPPED, AGAIN, breaking, opened, refusedRound, roundKeyOf, FEE,
  devices, SAID, lostDevice, OTHER_FED, OTHER_ID, farAway, withRelay, bal, useAt, readsAtOpen, pair, fundWhenRead, alone, dueRow, addFar, last, there,
  NOTE, atHome, twoTabs, keyOf,
};
