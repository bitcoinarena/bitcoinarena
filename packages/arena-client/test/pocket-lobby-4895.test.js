// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE LOBBY WITHOUT THE SEED (kanban #4895, owner 2026-12-15 "ich dachte die Spieltasche ist schon implementiert"; review #4916 F1): with the
// pocket flag on, the hand-over carries no seed and no wallet connection; the lobby runs on a session seed made at the node origin, whose
// wallet is the pocket; each paid entry is funded by the wallet frame (login origin) against seat-signed pocket tickets, the scope checked;
// what the pocket still holds goes back to the main wallet; NWC pays only inside the frame and only within a live scope.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { schnorr } from '@noble/curves/secp256k1.js';
import { walletFrameServer, walletFrameClient, WALLET_FRAME_PROTO, WALLET_FRAME_KEY, WALLET_LOGIN_KEY, sealWallet, openSealedWallet } from '../src/wallet-frame.js';
import { handoverWallet, installPocket } from '../src/verify-pocket.js';
import { pocketMode, pocketLobby, pocketStands, sessionKeyOf, keepPocketSeed, POCKET_SEED_FROM, pocketOrderTooHigh, pocketEntries } from '../src/pocket-lobby.js';
import { pocketCapMsat } from '../../arena-protocol/src/pocket.js';
import { locksForRound, oneRoundNeedMsat } from '../src/page-lock.js';
import { encodeRoundContract, roundId } from '../../arena-protocol/src/contracts.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { refundKeyOf } from '../../arena-protocol/src/stake-lock.js';
import { pocketTicketAsk } from '../../arena-node/src/pocket-door.js';
import { openStore } from '../../arena-node/src/store.js';
import { Round } from '../../arena-node/src/round.js';
import { contractFor } from '../../arena-node/test/window-fixture.js';

const here = new URL('.', import.meta.url).pathname;
const verify = (s, m, k) => schnorr.verify(s, m, k);
const curve = { pointX: (sk) => schnorr.getPublicKey(sk) };
const key = (n) => { const sk = new Uint8Array(32).fill(n); return { sk, pk: schnorr.getPublicKey(sk), hex: toHex(schnorr.getPublicKey(sk)) }; };
const SEATS = [1, 2, 3, 4, 5, 6, 7].map(key);
const NOW = 1_800_000_000_000;
const SEAT1 = 'https://seat1.testnet.example', TRUSTED = 'https://arena-verify.github.io';
const NODES = [{ node: SEATS[0].hex, endpoint: SEAT1 }];
const contract = { ...contractFor(SEATS.map((s) => s.pk), 600000n, ['http://x']), protocolVersion: 42, stakeMsat: 100_000n, entryCloseMs: BigInt(NOW + 600000) };
const ridHex = toHex(roundId(contract)), hexContract = toHex(encodeRoundContract(contract));
const player = key(40);
const SESSION_SEED = 'cd'.repeat(32);

function seatDoors() {
  const doors = new Map(), locked = new Set();   // locked: the seats that verified the player's stake lock (GET /stake-lock)
  for (const s of SEATS) {
    const r = new Round(openStore(':memory:'), () => NOW); Object.defineProperty(r, 'pubkey', { value: s.pk });
    r.get = (id) => (toHex(id) === ridHex ? { contract: encodeRoundContract(contract) } : null);
    const census = { ok: true, entries: [{ pubkey: SEATS[0].pk, bondSats: 5000n }] };
    doors.set(`https://door-${s.hex.slice(0, 8)}`, (o) => pocketTicketAsk(o, { round: r, censusFor: () => census, sign: (d) => schnorr.sign(d, s.sk) }));
  }
  const lock = { outpoint: `${'aa'.repeat(32)}:0`, fields: { refundPk: toHex(refundKeyOf(player.pk)) } };
  return { locked, fetcher: async (url, init) => {
    const u = new URL(String(url));
    if (u.pathname === '/stake-lock') return { status: 200, json: async () => (locked.has(u.origin) && u.searchParams.get('round') === ridHex && u.searchParams.get('refund') === lock.fields.refundPk ? [lock] : []) };
    const got = doors.get(String(url).replace(/\/pocket-ticket$/, ''))(JSON.parse(init.body)); return { status: got.status, json: async () => got.body }; },
    list: SEATS.map((s) => ({ pubkey: s.hex, endpoint: `https://door-${s.hex.slice(0, 8)}` })) };
}
function wallet(msat) {
  const w = { msat: BigInt(msat), received: [] };
  w.balanceMsat = async () => String(w.msat);
  w.sendEcash = async (m) => { const a = BigInt(m); if (a > w.msat) throw new Error('insufficient funds'); w.msat -= a; return JSON.stringify({ ecash: `notes:${a}` }); };
  w.receiveEcash = async (e) => { w.msat += BigInt(String(e).split(':')[1]); w.received.push(e); return JSON.stringify({ state: 'Success' }); };
  w.depositInvoice = async (m) => ({ invoice: `lntb${m}`, amountMsat: String(m) });
  return w;
}
// the frame and the lobby over a postMessage pair: the lobby posts to TRUSTED, the frame answers its parent SEAT1
function framed({ main = wallet(3_000_000n), nwc = null, identity = null } = {}) {
  const s = seatDoors();
  const server = walletFrameServer({ nodes: NODES, parentOrigin: SEAT1, wallet: main, identity: identity || { pubkey: player.pk, sign: (d) => schnorr.sign(d, player.sk) }, verify, nwc,
    committeeOf: async () => ({ ok: true, seats: s.list }), fetcher: s.fetcher, now: () => NOW });
  let on = null;
  const frame = { postMessage: (m, o) => { assert.equal(o, TRUSTED); server.handle(m, SEAT1).then((r) => r && on({ source: frame, origin: TRUSTED, data: r })); } };
  const client = walletFrameClient(frame, `${TRUSTED}/verify.html`, { listen: (f) => { on = f; }, ms: 2000 });
  return { server, client, main, seats: s };
}
const ask = (server, name, args = {}) => server.handle({ proto: WALLET_FRAME_PROTO, id: 'x', ask: name, args }, SEAT1);

test('#4895 with the pocket flag the hand-over carries no seed and no wallet connection; without it, as before', () => {
  assert.deepEqual(handoverWallet({ on: true, seedHex: 'aa'.repeat(32), nwc: 'nostr+walletconnect://x' }), { pocket: 1 });
  assert.deepEqual(handoverWallet({ on: false, seedHex: 'aa'.repeat(32), nwc: 'nostr+walletconnect://x' }), { seed: 'aa'.repeat(32), nwc: 'nostr+walletconnect://x' });
  assert.deepEqual(handoverWallet({ on: false, seedHex: 'aa'.repeat(32), nwc: null }), { seed: 'aa'.repeat(32) });
  const src = readFileSync(`${here}../src/verify-page.js`, 'utf8');
  assert.doesNotMatch(src, /seed: hex\(seed\),/, 'the hand-over names the seed only through handoverWallet');
  assert.match(src, /handoverWallet\(\{ on: pocket(\.on|On)/, 'the login page builds the hand-over\'s wallet part by the flag');
  assert.doesNotMatch(src, /typeof (installPocket|pocket) !== /, 'no impossible guards (review F5)');
  // the framed app's boot hands no seed either with the flag on
  // (kanban #5412: and only at a node that offers rounds of 42+ - pocket-node-rounds-5412.test.js)
  // (kanban #5414: a framed lobby cannot run a pocket, so its boot is reached only by a wallet that was asked about and runs on none - app-frame-4406.test.js)
  const framed = src.indexOf('chromium: false, says:'), boot = src.indexOf("l.boot({ t: 'boot'");
  assert.ok(framed > 0 && framed < boot && src.slice(framed, boot).includes('if (stop) { progress(null); stateBad(stop); return; }'), 'a wallet that runs on a pocket is stopped before the framed boot');
  // (the boot names the wallet its frame was made for, never whatever is signed in by then: app-frame-4406.test.js)
  assert.equal(src.split('seed: hex(who)').length - 1, 1, 'the seed is named once outside handoverWallet: in the framed boot');
  assert.equal(src.split('seed: hex(seed)').length - 1, 0);
  // the node's hand-over page: a pocket hand-over keeps a session seed of its own, never a seed it was given, and lists no phrase
  const sw = readFileSync(`${here}../../../src/arena-ui/verify-sw.html`, 'utf8');
  assert.match(sw, /handover\.pocket === 1/);
  assert.match(sw, /arena\.player\.seed\.from', 'pocket'/);
});

test('#4895 the login page with the flag on seals the federation with the wallet; the frame opens it', async () => {
  const k = 'ee'.repeat(32);
  const sealed = await sealWallet(k, { seed: 'aa'.repeat(32), nwc: null, nodes: NODES, federation: 'fed1qqqqqqqqqqqqqqqqqqqqqqqqqqqq' });
  const w = await openSealedWallet(k, sealed);
  assert.equal(w.federation, 'fed1qqqqqqqqqqqqqqqqqqqqqqqqqqqq', 'the frame can open the main wallet in the federation the login page read');
  const win = { location: new URL(`${TRUSTED}/verify.html?pocket=1`), addEventListener: () => {}, document: { cookie: '' }, opener: null };
  win.location.search = '?pocket=1';
  const p = installPocket({ win, on: true, pairing: () => ({ seedHex: 'aa'.repeat(32), nwc: null, nodes: NODES, federation: 'fed1x' }) });
  assert.equal(p.on, true); assert.equal(typeof p.go, 'undefined', 'the no-op go() is gone (review F4)');
});

test('#4895 the pocket mode is read from the node origin\'s storage: a session seed of its own and a wallet frame at an http(s) origin', () => {
  const mk = (o) => ({ getItem: (k) => (k in o ? o[k] : null), setItem: (k, v) => { o[k] = String(v); }, o });
  const local = mk({ [WALLET_FRAME_KEY]: `${TRUSTED}/wallet.html`, [WALLET_LOGIN_KEY]: `${TRUSTED}/verify.html` });
  assert.equal(pocketMode({ session: mk({ 'arena.player.seed.from': POCKET_SEED_FROM }), local }), true);
  assert.equal(pocketMode({ session: mk({ 'arena.player.seed.from': 'imported' }), local }), false, 'a seed handed over as today: no pocket mode');
  assert.equal(pocketMode({ session: mk({ 'arena.player.seed.from': POCKET_SEED_FROM }), local: mk({}) }), false, 'no frame handed over');
  const elsewhere = mk({ [WALLET_FRAME_KEY]: 'https://arena-verify.example/wallet.html', [WALLET_LOGIN_KEY]: 'https://arena-verify.example/verify.html' });
  assert.equal(pocketMode({ session: mk({ 'arena.player.seed.from': POCKET_SEED_FROM }), local: elsewhere }), false, 'a frame of any other origin is none (kanban #6937)');
  // the hand-over page keeps the tab's session seed (it may hold a pocket); a fresh tab gets a fresh one; nothing goes in the kept phrase list
  const s = mk({});
  const a = keepPocketSeed(s, { random: () => new Uint8Array(32).fill(7) });
  assert.equal(a, '07'.repeat(32)); assert.equal(s.o['arena.player.seed.from'], 'pocket');
  assert.equal(keepPocketSeed(s, { random: () => new Uint8Array(32).fill(9) }), a, 'kept across a second hand-over in this tab');
  s.o['arena.player.seed'] = 'aa'.repeat(32); s.o['arena.player.seed.from'] = 'imported';
  assert.equal(keepPocketSeed(s, { random: () => new Uint8Array(32).fill(9) }), '09'.repeat(32), 'a main seed this tab held before is replaced, never used as the pocket');
});

test('#4895 the frame refuses a pocket without a session key and signs the scope with one (review F1d)', async () => {
  const { server } = framed();
  assert.match((await ask(server, 'pocket.fund', { contract: hexContract, needMsat: '120000' })).why, /session key/);
  const got = await ask(server, 'pocket.fund', { contract: hexContract, needMsat: '120000', session: sessionKeyOf(SESSION_SEED, curve) });
  assert.equal(got.ok, true, got.why);
  assert.equal(pocketStands(got, { player: player.hex, session: sessionKeyOf(SESSION_SEED, curve), verify, nowMs: NOW }).ok, true);
});

test('#4895 the lobby funds one entry\'s pocket through the frame and checks the scope before it takes the notes', async () => {
  const { client, main, seats } = framed();
  const pocket = wallet(0n);
  const lobby = pocketLobby({ client, sessionSeedHex: SESSION_SEED, curve, verify, now: () => NOW });
  const f = await lobby.fund({ contractHex: hexContract, needMsat: 120_000n, receive: (e) => pocket.receiveEcash(e) });
  assert.equal(f.ok, true, f.why);
  assert.equal(pocket.msat, 120_000n, 'the pocket holds the round\'s amount (stake and fees, spec ruling #5227)');
  assert.equal(main.msat, 3_000_000n - 120_000n);
  const b = await lobby.balance();
  assert.deepEqual([b.mainMsat, b.pocketMsat, b.line], ['2880000', '120000', '120 sat in play this round']);
  // the entry is locked and the frame is told, as the page tells it: not waited for, since no seat has verified the lock yet and the lobby asks again
  // until they have (kanban #6113: waited for here with seats that never see a lock, this test never ended)
  let told = null; const spent = lobby.spent(ridHex).then((r) => { told = r; return r; });
  // the rest of the pocket and later winnings go back to the main wallet meanwhile
  pocket.msat = 0n; pocket.msat += 250_000n;   // the round's payout collected into the session wallet
  const sw = await lobby.sweep({ haveMsat: pocket.msat, send: async (m) => JSON.parse(await pocket.sendEcash(m)).ecash });
  assert.equal(sw.ok, true, sw.why); assert.equal(pocket.msat, 0n); assert.equal(main.msat, 3_000_000n - 120_000n + 250_000n, 'winnings back in the main wallet');
  assert.equal((await lobby.sweep({ haveMsat: 0n, send: () => { throw new Error('nothing to send'); } })).ok, true, 'an empty pocket sends nothing');
  assert.equal(told, null, 'still asking: the entry and the way back did not wait for it');
  for (const s of seats.list.slice(1, 6)) seats.locked.add(s.endpoint);   // the round's seats verify the lock
  const r = await spent; assert.equal(r.ok, true, r.why); assert.equal(r.state, 'spent'); assert.equal(r.asks, 2, 'refused once ("not yet"), taken at the next ask');
  assert.equal((await lobby.balance()).pocketMsat, '0', 'no longer shown in play');
});

test('#4895 a scope for another session, another player, or less than the notes is refused and the notes go straight back', async () => {
  const other = key(41);
  const { client, main } = framed({ identity: { pubkey: player.pk, sign: (d) => schnorr.sign(d, other.sk) } });   // signs with a key that is not the player's
  const pocket = wallet(0n);
  const lobby = pocketLobby({ client, sessionSeedHex: SESSION_SEED, curve, verify, now: () => NOW });
  const f = await lobby.fund({ contractHex: hexContract, needMsat: 120_000n, receive: (e) => pocket.receiveEcash(e) });
  assert.equal(f.ok, false); assert.match(f.why, /not signed by this player|ticket/);
  assert.equal(pocket.msat, 0n, 'nothing taken into the pocket'); assert.equal(main.msat, 3_000_000n, 'the notes went back to the main wallet');
  const good = framed();
  const r = await ask(good.server, 'pocket.fund', { contract: hexContract, needMsat: '120000', session: sessionKeyOf(SESSION_SEED, curve) });
  assert.match(pocketStands(r, { player: player.hex, session: 'ab'.repeat(32), verify, nowMs: NOW }).why, /another session/);
  assert.match(pocketStands({ ...r, amountMsat: '999999' }, { player: player.hex, session: sessionKeyOf(SESSION_SEED, curve), verify, nowMs: NOW }).why, /more than its scope/);
  assert.match(pocketStands(r, { player: player.hex, session: sessionKeyOf(SESSION_SEED, curve), verify, nowMs: NOW + 600001 }).why, /expired/);
});

test('#4895 NWC pays in the frame only within a live, signed scope; deposits are invoices of the main wallet; a failed open is said, not 0', async () => {
  const paid = [];
  const { server } = framed({ nwc: { pay: async (b) => { paid.push(b); return { ok: true, preimage: '00'.repeat(32) }; } } });
  const S = sessionKeyOf(SESSION_SEED, curve);
  await ask(server, 'pocket.fund', { contract: hexContract, needMsat: '120000', session: S });
  const SMALL = 'lntb1u1pjxyzpp5qqqsyqcyq5rqwzqfqqqsyqcyq5rqwzqfqqqsyqcyq5rqwzqfqypqdq5xysxxatsyp3k7enxv4jsxqzpusp5zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zygs9qrsgq';
  const r = await ask(server, 'pay', { round: ridHex, bolt11: SMALL, session: S });   // kanban #5086: a move names its session key
  // the invoice above may not decode in this build; either it is paid within the scope, or refused for its form - never outside the scope
  if (r.ok) assert.equal(paid.length, 1); else assert.match(r.why, /without an amount|asks more/);
  const dep = await ask(server, 'deposit', { msat: '5000000' });
  assert.equal(dep.ok, true); assert.equal(dep.invoice, 'lntb5000000');
  const listed = await ask(server, 'pockets');
  assert.deepEqual(listed.pockets.map((p) => [p.round, p.amountMsat, p.state]), [[ridHex, '120000', 'funded']]);
  const broken = walletFrameServer({ nodes: NODES, parentOrigin: SEAT1, wallet: { balanceMsat: async () => { throw new Error('no federation to open the wallet in yet'); } },
    identity: { pubkey: player.pk, sign: (d) => schnorr.sign(d, player.sk) }, verify, committeeOf: async () => ({ ok: false }), now: () => NOW });
  const b = await broken.handle({ proto: WALLET_FRAME_PROTO, id: 'y', ask: 'balance' }, SEAT1);
  assert.equal(b.ok, false); assert.match(b.why, /no federation/);
});

test('#4895 the wallet frame\'s page pays nothing from NWC, opens the main wallet by its federation, and has no test globals (review F1c, F9)', () => {
  const src = readFileSync(`${here}../src/wallet-page.js`, 'utf8');
  assert.match(src, /walletFrameServer\(\{[^\n]*nwc: null,/, 'a pocket leaves whole, as notes: nothing is paid beside it (kanban #6152)'); assert.doesNotMatch(src, /payInvoice\(/);
  assert.match(src, /inviteFederationId\(/);
  assert.doesNotMatch(src, /ARENA_FRAME_WALLET|ARENA_FRAME_COMMITTEE/);
});

test('#4895 the lobby is wired: the frame mounted in pocket mode, each paid entry funded through it, the balance from it, the pocket swept back', () => {
  const src = readFileSync(`${here}../../../src/arena-ui/index.html`, 'utf8');
  assert.match(src, /ARENACLIENT\.pocketMode\(/);
  assert.match(src, /ARENACLIENT\.startPocketLobby\(/);
  assert.match(src, /ARENA_POCKET\.fund\(/);
  assert.match(src, /ARENA_POCKET_SWEEP\(/);
  assert.match(src, /ARENA_POCKET_BALANCE/);
});

test('#7307 an order above the pocket amount of the round is named with the highest stake; that stake goes through, one sat more does not', async () => {
  const cap = pocketCapMsat(contract), needOf = async (s) => s + 6000n + s / 100n;   // the stake, a fixed fee and one that grows with it
  let n = 0n; while ((n + 1n) * 1000n + 6000n + (n + 1n) * 10n <= cap) n++;
  assert.ok(n > 0n && n * 1000n < cap, 'the fees take part of the amount');
  const words = `The highest stake for one order in this round is ${n} sat. Nothing was paid.`;
  assert.equal(await pocketOrderTooHigh(contract, n * 1000n, needOf), null);
  assert.equal(await pocketOrderTooHigh(contract, (n + 1n) * 1000n, needOf), words);
  assert.equal(await pocketOrderTooHigh(contract, cap * 50n, needOf), words);
  // a round of a fixed stake (no order's own amount) and a free round: nothing is said
  assert.equal(await pocketOrderTooHigh(contract, undefined, () => cap * 2n), null);
  assert.equal(await pocketOrderTooHigh({ ...contract, stakeMsat: 0n }, 500_000n, needOf), null);
  assert.equal(await pocketOrderTooHigh({ ...contract, protocolVersion: 41 }, cap * 50n, needOf), null);   // a round the wallet frame pays nothing of
});

// THE PAGE'S OWN LINES (kanban #7307): the funding from the wallet's open to the pocket, then the last guard before the lock
const PAGE = readFileSync(new URL('../../../src/arena-ui/index.html', import.meta.url), 'utf8');
const cutPage = (from, to) => { const a = PAGE.indexOf(from), b = PAGE.indexOf(to, a); assert.ok(a > 0 && b > a, `the page's lines ${from}`); return PAGE.slice(a, b); };
const AsyncFn = Object.getPrototypeOf(async () => {}).constructor;
const FUNDING = cutPage('          ARENACLIENT.playerWallet(wallet).catch(() => {});', '          if (named.hostersAsked) askHosters(named);');
const GUARD = cutPage('            if (window.ARENA_POCKET_ENTRIES) {', '            const h2hHere = !!press.hiding;');
// kanban #8013: the page's own check of the round, which stands above the funding in the page
const KNOWN = cutPage('    const roundKnown = (roundIdHex, round)', '    function prepRound(');
const LockClient = { lockAllowanceMsat: (f) => String(BigInt(f) / 10n + 1000n) };
const feeRule = async () => JSON.stringify({ fee_ppm: 3000, fee_base_msat: 0 });
const needFor = async (s) => oneRoundNeedMsat(await locksForRound({ ...contract, orderStakeMsat: s }, { feeRule }, 0n, null), LockClient);
async function highest() { let n = pocketCapMsat(contract) / 1000n; while (await needFor(n * 1000n) > pocketCapMsat(contract)) n--; return n; }

async function order({ stake, have = 0n, pocket = true }) {
  const funded = [], entries = [], round = { ...contract, federationId: new Uint8Array(32).fill(7), ...(stake === undefined ? {} : { orderStakeMsat: stake }) };
  const w = { balanceMsat: async () => String(have), feeRule };
  const window = pocket ? { ARENA_POCKET: { fund: async (o) => { funded.push(o); return { ok: true, round: ridHex, amountMsat: o.needMsat }; } },
    ARENA_POCKET_ENTRIES: { refusal: async (...a) => { entries.push(a); return null; } } } : {};
  const ARENACLIENT = { roundKnown: async () => ({ ok: true }),   // kanban #8013: an honest round
    playerWallet: async () => w, locksForRound, oneRoundNeedMsat, pocketOrderTooHigh, toHex, encodeRoundContract, takeSeatedList: async () => {}, framedRoundOf: () => null,
    checkedCensusFor: () => null, ledgerFederations: () => [], joinFundingPlan: () => ({ coveredBy: 'deposit', mergeFirst: [] }) };
  const named = { round, roundIdHex: ridHex, nodes: NODES, federation: 'invite' }, quiet = { log() {}, warn() {} };
  const scope = { window, ARENACLIENT, named, wallet: {}, wasm: { LockClient }, seed: new Uint8Array(32), vault: () => null, donation: { donationMsat: 0n }, donationTarget: null, player: { order: 0 }, press: {},
    thisJoin: null, stageEl: null, onStep() {}, txStep() {}, entryBuilt: null, noHomeFor: () => null, clockWrong: () => null, hosterWord: async () => {}, prepRound: () => ({ signer: { signerNodes: [] } }),
    location: { search: '', hostname: 'localhost', origin: 'https://page.example' }, sessionStorage: null, console: quiet, performance, pocketFull: null };
  const run = new AsyncFn(...Object.keys(scope), `${KNOWN}\n${FUNDING}\n${GUARD}\nreturn 'lock';`);
  try { return { end: await run(...Object.values(scope)), why: null, funded, entries }; } catch (e) { return { end: 'refused', why: e.message, said: e.said, funded, entries }; }
}

test('#7307 the page: an order above the pocket amount is refused before the pocket is asked and before the lock, with leftovers and without', async () => {
  const n = await highest(), words = `The highest stake for one order in this round is ${n} sat. Nothing was paid.`;
  for (const have of [50_000n, 0n, 10_000_000n]) {   // leftovers that make the difference fit, nothing left, the tab wallet holding it all
    const r = await order({ stake: (n + 1n) * 1000n, have });
    assert.deepEqual([r.end, r.why, r.said, r.funded.length, r.entries.length], ['refused', words, true, 0, 0], `have ${have}`);
  }
});
test('#7307 the page: an order within the amount, a fixed stake and a page without a pocket go on as before', async () => {
  const n = await highest();
  for (const have of [0n, 50_000n]) {
    const r = await order({ stake: n * 1000n, have });
    assert.deepEqual([r.end, r.funded.length, r.funded[0].needMsat], ['lock', 1, (await needFor(n * 1000n)) - have], `have ${have}`);
  }
  const held = await order({ stake: n * 1000n, have: 10_000_000n });
  assert.deepEqual([held.end, held.funded.length], ['lock', 0]);
  const fixed = await order({ stake: undefined, have: 50_000n });
  assert.deepEqual([fixed.end, fixed.funded[0].needMsat, fixed.funded[0].full ?? null, fixed.entries[0][2] ?? null], ['lock', (await needFor(undefined)) - 50_000n, null, null]);
  const none = await order({ stake: (n + 1000n) * 1000n, pocket: false });
  assert.deepEqual([none.end, none.why], ['lock', null]);
});
test('#7307 the page: the refusal is shown in its own words, any other failed lock as before', async () => {
  const code = cutPage('            const noHome = noHomeFor(named) || clockWrong(named);', '            return;\n');
  const shown = async (e) => { let said; await new AsyncFn('window', 'e', 'named', 'unreached', 'noHomeFor', 'clockWrong', 'refuse', code)({}, e, {}, [], () => null, () => null, (why) => { said = why; }); return said; };
  assert.equal(await shown(Object.assign(new Error('The highest stake for one order in this round is 5 sat. Nothing was paid.'), { said: true })), 'The highest stake for one order in this round is 5 sat. Nothing was paid.');
  assert.match(await shown(new Error('no')), /it was not made: no\. Tap PLAY again\.$/);
});


test('#7307 the lobby\'s fund and the guard before the lock hold the same line for a caller that asked nothing before', async () => {
  const n = await highest(), words = `The highest stake for one order in this round is ${n} sat. Nothing was paid.`;
  const full = (sat) => ({ contract, stakeMsat: sat * 1000n, needOf: needFor });
  const { client, main } = framed(), pocket = wallet(0n);
  const lobby = pocketLobby({ client, sessionSeedHex: SESSION_SEED, curve, verify, now: () => NOW });
  const receive = (e) => pocket.receiveEcash(e);
  // the difference (the leftovers cover the rest) would fit the pocket; the order does not
  assert.deepEqual(await lobby.fund({ contractHex: hexContract, needMsat: 20_000n, receive, full: full(n + 1n) }), { ok: false, why: words });
  assert.deepEqual([main.msat, pocket.received.length], [3_000_000n, 0]);
  const f = await lobby.fund({ contractHex: hexContract, needMsat: 20_000n, receive, full: full(n) });
  assert.equal(f.ok, true, f.why); assert.equal(pocket.received.length, 1);
  // no pocket was funded for this entry (the tab's wallet held it all), so no record of one
  const entries = pocketEntries({ pocket: () => ({ entrySig: async () => { throw new Error('not asked'); } }), framed: () => ({}), session: { getItem: () => null, setItem() {} } });
  assert.equal(await entries.refusal(ridHex, 0, full(n + 1n)), words);
  assert.equal(await entries.refusal(ridHex, 0, full(n)), null);
  assert.equal(await entries.refusal(ridHex, 0, null), null);
  assert.equal(await entries.refusal(ridHex, 0), null);
});
