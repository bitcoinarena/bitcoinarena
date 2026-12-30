// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #6157: the wallet page (wallet-page.js) funds a pocket only on the word of the committee it drew itself - and still funds every honest
// round: seven seated of nine drawn, a reserve seat moved up, no seating read, a silent seat, an order above 0, both test networks.
import test from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import { chainOf, FIRST_TIME, SPACING } from '../../arena-protocol/tools/chainview.js';
import { bondTransaction } from '../../arena-protocol/tools/bond.js';
import { advertId } from '../../arena-protocol/src/advert.js';
import { encodeRoundContract, decodeRoundContract, roundId } from '../../arena-protocol/src/contracts.js';
import { NETWORK_ID_REGTEST, NETWORK_ID_TESTNET4 } from '../../arena-protocol/src/genesis-ids.js';
import { genesisFor } from '../../arena-protocol/src/genesis.js';
import { walletSecretFor } from '../../arena-client/src/page-lock.js';
import { identitySecretFor } from '../../arena-protocol/src/player-key.js';
import { pageCurve } from '../../arena-client/src/page-curve.js';
import { toHex, sha256 } from '../../arena-protocol/src/hash.js';
import { blockHashOf } from '../../arena-protocol/src/chain.js';
import { parseTransaction } from '../../arena-protocol/src/tx.js';
import { deriveCensus } from '../../arena-protocol/src/census.js';
import { committeeFromChain } from '../../arena-protocol/src/client-committee.js';
import { encodeSeatingCertificate, signSeating } from '../../arena-protocol/src/seating.js';
import { pocketTicketFromJson, pocketTicketId, pocketTicketToJson } from '../../arena-protocol/src/pocket.js';
import { keyFor, bondFor } from './curve.js';
import { bondSetFor } from '../src/curve.js';
import { inviteForGuardians } from '../src/invite.js';
import { contractFor } from './window-fixture.js';
import { NEXTBLOCK_GAME_ID } from '../../nextblock/plugin/nextblock.js';
import { bech32Decode, bech32Encode } from '../../arena-protocol/src/bech32.js';
import { keepAgreedChain, agreedChainKey } from '../../arena-client/src/headers.js';
import { anchorHeightFor } from '../../arena-client/src/committee.js';
import { holdRoundGame } from '../../arena-client/src/games.js';
import { signManifestWithSeed, devPubkeyOf } from '../src/owner-dev.js';
import { RESULT_TYPE, PAYOUT_RULE, NO_PARENT } from '../../arena-protocol/src/manifest.js';
import { tableAnchorOf } from '../../arena-protocol/src/known-game.js';
import { holdManifest, clearHeldGames } from '../../arena-protocol/src/game-registry.js';

{ const real = globalThis.setInterval; globalThis.setInterval = (...x) => { const t = real(...x); t.unref(); return t; }; }   // the frame's own look runs as long as its tab: not the test
const b32 = (n) => new Uint8Array(32).fill(n), NODES = Array.from({ length: 12 }, (_, i) => i + 1), A = 1, B = 2, hexOf = (n) => toHex(keyFor(n));
// two games of tables, each known by its signed manifest alone (#7935)
const DEV = b32(0x77), BODY = { gameDevPubkey: devPubkeyOf(DEV), version: 1, parentManifestId: NO_PARENT, cores: [{ hash: b32(1), configs: [b32(0x10)] }], roundPeriodMs: 0n, payoutRule: PAYOUT_RULE.RANK_CURVE,
  rankNumerator: 3, rankDenominator: 4, clients: [b32(0xc1)], gameDonationSetId: b32(0xd0), requiredProtocolVersion: 42, resultType: RESULT_TYPE.HEAD_TO_HEAD, players: 2, moveCount: 3, revealWindowMs: 10000n,
  runTicksMax: 0, minScore: 2, roundFacts: { sharedWorld: [], seatsPerTable: 2 } };
const DUEL = signManifestWithSeed({ ...BODY, gameName: 'duel' }, DEV), DUEL2 = signManifestWithSeed({ ...BODY, gameName: 'duel2' }, DEV), idBytes = (g) => Uint8Array.from(Buffer.from(g.gameId, 'hex'));
const HEIGHT = 24, TIP = 36, verify = (s, m, k) => schnorr.verify(s, m, k);
const NETS = { regtest: NETWORK_ID_REGTEST, testnet4: NETWORK_ID_TESTNET4 }, worldOf = (network) => { const g = genesisFor(network), first = Number(anchorHeightFor(NETS[network]) || 0);
const advertOf = (n) => ({ nodePubkey: keyFor(n), operatorId: `operator-${n}`, protocolVersions: [40, 41, 42], roles: ['game', 'verify', 'settlement'], hostedGames: [NEXTBLOCK_GAME_ID, idBytes(DUEL), idBytes(DUEL2)].sort((a, b) => (toHex(a) < toHex(b) ? -1 : 1)),
  endpoint: `ws://node${n}`, region: 'eu-west', capacityClass: 1, softwareHash: b32(2), settlementCapabilities: 0, lightningCapabilities: 0, bondTxid: new Uint8Array(32),
  bondVout: 0, bondScriptTemplateVersion: 1, payoutPubkey: b32(3), guardianOf: [], timestamp: 1788700000000n });
const bonds = NODES.map((n) => bondTransaction(advertOf(n), { signature: schnorr.sign(advertId(advertOf(n)), b32(n)), previousTxid: b32(0xa0 + n), previousVout: 0, network, outputKey: bondFor(keyFor(n), { maturity: g.bondMaturity, set: g.arbitrationKeys }) }));
const view = chainOf(Array.from({ length: TIP + 1 }, (_, h) => ({ transactions: h >= 1 && h <= bonds.length ? [bonds[h - 1]] : [] })), first), headers = view.blocks.map((b) => b.header);
const byTxid = new Map(bonds.map((raw) => [toHex(parseTransaction(raw).txid), raw])), evidence = bonds.map((raw) => ({ transaction: toHex(raw), branch: [], position: 0 }));
return { view, headers, byTxid, evidence, first }; };
const world = { regtest: worldOf('regtest'), testnet4: worldOf('testnet4') };
const CLOSE = BigInt(Date.now() + 600000);
const asRead = (over) => decodeRoundContract(encodeRoundContract({ ...contractFor([keyFor(B)], 600000n, ['http://x']), networkId: NETWORK_ID_REGTEST, protocolVersion: 42, gameVerifySlots: 7, settlementSlots: 7,
  censusConfirmations: 6, censusHeight: HEIGHT, committeeTimeMs: BigInt(FIRST_TIME + 19 * SPACING) * 1000n, entryCloseMs: CLOSE, startTimeMs: CLOSE + 60500n, ...over }));
const BASE = 'lntb20m1pvjluezsp5zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zygshp58yjmdan79s6qqdhdzgynm4zwqd5d7xmw5fk98klysy043l2ahrqspp5qqqsyqcyq5rqwzqfqqqsyqcyq5rqwzqfqqqsyqcyq5rqwzqfqypqfpp3x9et2e20v6pu37c5d9vax37wxq72un989qrsgqdj545axuxtnfemtpwkc45hx9d2ft7x04mt8q7y6t0k2dge9e7h8kpy9p34ytyslj3yu569aalz2xdk8xkd7ltxqld94u8h2esmsmacgpghe9k8';
const BOLT11 = bech32Encode('lntb1000n', bech32Decode(BASE, { limit: Infinity }).words);   // 100,000 msat
let bondMsat = 0n, stake = 1_000_000n;
/** A round with its draw, `nodes` as the page would write them; every call another stake, so another round. */
function roundOf(over = {}, { network = 'testnet4', nodesOf = (d) => d.slice(0, 7) } = {}) {
  stake += 1000n;
  const { view, headers, byTxid, evidence, first } = world[network];
  const base = { stakeMsat: stake, networkId: NETS[network], censusHeight: first + HEIGHT, ...over }, bond = bondSetFor(network);
  const census = deriveCensus(view, { contract: asRead(base), bond, resolve: (e) => { const raw = byTxid.get(toHex(e.txid)); return raw ? { transaction: raw } : null; } });
  assert.equal(census.ok, true, census.why);
  bondMsat = BigInt(census.entries[0].bondSats) * 1000n;
  const x = asRead({ ...base, censusRoot: census.root }), d = committeeFromChain({ contract: x, roundId: roundId(x), headers, firstHeight: first, evidence, bond, verify });
  assert.equal(d.ok, true, d.why);
  const c = asRead({ ...base, censusRoot: census.root, nodes: nodesOf(d.drawn.settlement) });
  assert.equal(toHex(roundId(c)), toHex(roundId(x)), 'the id says nothing of `nodes`');
  return { c, evidence, rid: roundId(c), drawn: d.drawn.settlement.map((k) => NODES.find((n) => hexOf(n) === toHex(k))) };
}
const certOf = (rid, role, seated) => { const s = seated.map(keyFor); return toHex(encodeSeatingCertificate({ roundId: rid, role, seated: s,
  signatures: seated.map((n) => ({ nodePubkey: keyFor(n), signature: signSeating({ roundId: rid, role, seated: s }, (m) => schnorr.sign(m, b32(n))) })) })); };

// THE SEATS: `net.seated` the seats of the certificate every node hands (null: none handed), `net.signs` who signs a ticket, `net.silent` who never answers
let net = null; const asked = [];
globalThis.fetch = async (url, init = {}) => {
  const u = new URL(String(url)), n = Number(/^node(\d+)$/.exec(u.hostname)[1]), json = (o) => new Response(JSON.stringify(o), { status: 200 });
  if (net.silent.includes(n)) return new Promise((_, no) => { if (init.signal) init.signal.addEventListener('abort', () => no(new Error('no answer'))); });
  if (u.pathname === '/census') return json({ entries: net.evidence });
  if (u.pathname === '/game-manifest' && net.manifest) { net.manifestAsks.push(n); const hex = net.manifest(n); return hex ? new Response(Uint8Array.from(Buffer.from(hex, 'hex')), { status: 200 }) : new Response('no', { status: 404 }); }
  if (u.pathname === '/seating' && net.seated) return json({ cert: certOf(net.rid, u.searchParams.get('role'), net.seated) });
  if (u.pathname === '/pocket-ticket') { asked.push(n);
    if (!net.signs.includes(n)) return new Response(JSON.stringify({ ok: false, why: 'this seat does not sit on that round' }), { status: 409 });
    const t = pocketTicketFromJson(JSON.parse(init.body).ticket), id = pocketTicketId(t);
    return json({ ok: true, ticket: pocketTicketToJson(t), id: toHex(id), seat: hexOf(n), sig: toHex(schnorr.sign(id, b32(n))) }); }
  return new Response('this seat holds no such round', { status: 404 });
};
const SELF = 'https://login.example', HOST = `http://node${A}`, store = new Map(), listeners = [], said = [];
const parent = { postMessage: (m) => said.push(m) }, set = (k, value) => Object.defineProperty(globalThis, k, { value, configurable: true, writable: true });
set('location', { origin: SELF, href: `${SELF}/wallet.html`, ancestorOrigins: [HOST] });
set('localStorage', { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => { store.set(k, String(v)); }, removeItem: () => {} });
set('document', { cookie: '', referrer: '', addEventListener: () => {} });
set('window', { parent, top: { opener: null }, addEventListener: (t, f) => { if (t === 'message') listeners.push(f); } });
const wallet = { sent: 0n }, tell = async (ev) => { for (const f of listeners) await f(ev); };
const page = await import('../../arena-client/src/wallet-page.js');
page.useFrameHooks({ openWallet: async () => ({ balanceMsat: async () => '5000000000', sendEcash: async (m) => { wallet.sent += BigInt(m); return JSON.stringify({ ecash: `notes:${m}:${asked.length}` }); }, receiveEcash: async () => '{}' }) });
await new Promise((r) => setTimeout(r, 50));
for (const k of Object.keys(NETS)) keepAgreedChain(agreedChainKey(NETS[k]), { ok: true, headers: world[k].headers, anchor: blockHashOf(world[k].headers[0]) });
const pair = (seed = '09') => tell({ origin: SELF, source: null, data: { proto: 'arena-wallet/1', t: 'paired', seed: seed.repeat(32), nwc: `nostr+walletconnect://${'ab'.repeat(32)}?relay=wss://relay.example&secret=${'cd'.repeat(32)}`, nodes: NODES.map((n) => ({ node: hexOf(n), endpoint: `http://node${n}` })) } });
await pair();
let asks = 0;
async function fund(r, seats, { order = 0 } = {}) {
  net = { rid: r.rid, evidence: r.evidence, seated: null, signs: [], silent: [], ...seats }; asked.length = 0; wallet.sent = 0n;
  const id = `f${++asks}`;
  await tell({ origin: HOST, source: parent, data: { proto: 'arena-wallet/1', id, ask: 'pocket.fund', args: { contract: toHex(encodeRoundContract(r.c)), needMsat: String(r.c.stakeMsat), session: b32(asks).reduce((s, x) => s + x.toString(16).padStart(2, '0'), ''), order } } });
  return { reply: said.find((m) => m.id === id) || {}, sent: wallet.sent };
}
const paid = (g, what) => { assert.equal(g.reply.ok, true, `${what}: ${g.reply.why}`); assert.ok(g.sent > 0n, `${what}: the pocket was sent`); };
const kept = (g, why, what) => { assert.equal(g.sent, 0n, `${what}: nothing left the wallet`); assert.equal(g.reply.ok, false); assert.match(String(g.reply.why), why, what); };

test('#6157 seven seated of nine drawn: funded, with the two reserves asked nothing', async () => {
  const r = roundOf(), seated = r.drawn.slice(0, 7);
  assert.equal(r.drawn.length, 9);
  paid(await fund(r, { seated, signs: seated }), 'the round as ever');
  assert.ok(asked.every((n) => seated.includes(n)), 'only seated nodes are asked');
});
test('#6157 a reserve seat moved up, a page that wrote the older seats or none: funded', async () => {
  for (const nodesOf of [(d) => d.slice(0, 7), () => []]) {
    const r = roundOf({}, { nodesOf }), seated = [...r.drawn.slice(0, 1), ...r.drawn.slice(2, 8)];
    paid(await fund(r, { seated, signs: seated }), 'the reserve moved up');
  }
});
test('#6157 a silent seat and one that refuses: five of the seven sign, funded; no seating read: the nine drawn are asked, funded', async () => {
  const r = roundOf(), seated = r.drawn.slice(0, 7), out = seated.filter((n) => n !== A);
  paid(await fund(r, { seated, signs: out.slice(0, 5), silent: out.slice(5, 6) }), 'one silent');
  const q = roundOf(), sit = [...q.drawn.slice(0, 1), ...q.drawn.slice(3, 9)];
  paid(await fund(q, { signs: sit }), 'no seating read, both reserves moved up');
});
test('#6157 five seats seated: the others all sign, with the hoster still five; one short: nothing is sent', async () => {
  let r; do r = roundOf(); while (!r.drawn.includes(A));
  const seated = r.drawn.filter((n, i) => n === A || r.drawn.slice(0, i).filter((x) => x !== A).length < 4);
  assert.equal(seated.length, 5);
  kept(await fund(r, { seated, signs: seated.filter((n) => n !== A).slice(0, 3) }), /signed by 3 of the round's seats, 4 are needed/, 'three of four');
  paid(await fund(r, { seated, signs: seated }), 'four and the hoster');
});
test('#6157 a regtest round: funded where this page itself is local, refused anywhere else; an order above 0: funded', async () => {
  const r = roundOf({}, { network: 'regtest' }), seated = r.drawn.slice(0, 7), href = location.href;
  kept(await fund(r, { seated, signs: NODES }), /not on this wallet's network/, 'regtest is anyone\'s to mine');
  location.href = 'http://localhost:9999/wallet.html';
  try { paid(await fund(r, { seated, signs: seated }), 'a devnet\'s own page'); } finally { location.href = href; }
  const q = roundOf(), sit = q.drawn.slice(0, 7);
  paid(await fund(q, { seated: sit, signs: sit }, { order: 3 }), 'order 3');
});
test('#6157 four colluding seats named alone, or a round of two slots: nothing is sent', async () => {
  let r; do r = roundOf({}, { nodesOf: (d) => d.slice(0, 2) }); while (r.drawn.slice(0, 5).includes(A));
  kept(await fund(r, { signs: r.drawn.slice(0, 4) }), /signed by 4 of the round's seats, 5 are needed/, 'four of nine');
  const two = roundOf({ gameVerifySlots: 2, settlementSlots: 2 }, { nodesOf: (d) => d.slice(0, 2) });
  kept(await fund(two, { signs: NODES }), /that round has 2\/2 seats, a paid round has 7/, 'two slots');
});
test('#6157 more than the hoster\'s bond in one pocket: nothing is sent, whoever signs', async () => {
  roundOf(); const r = roundOf({ stakeMsat: bondMsat }), seated = r.drawn.slice(0, 7);   // the stake alone is the bond: with its fees it is above
  kept(await fund(r, { seated, signs: NODES }), /./, 'above the bond'); assert.equal(r.c.stakeMsat, bondMsat);
  assert.equal(asked.length, 0, 'no seat is asked');
});
test('#6157 bonds counted under the network\'s floor, by the round or by one of its roles: nothing is sent', async () => {
  const rules = (over) => ({ equivocation: b32(1), noQuorum: b32(1), finality: b32(1), slashing: b32(1), disconnect: 0, claimWindowDays: 7, bondMinGameVerifySats: 50000n, bondMinSettlementSats: 50000n, ...over });
  for (const over of [{ bondMinSats: 1n }, { rules: rules({ bondMinGameVerifySats: 1n }) }, { rules: rules({ bondMinSettlementSats: 1n }) }]) {
    const r = roundOf(over), seated = r.drawn.slice(0, 7);
    kept(await fund(r, { seated, signs: NODES }), /counts bonds under 50000 sat/, JSON.stringify(Object.keys(over)));
  }
  const ok = roundOf({ rules: rules({}) }), seated = ok.drawn.slice(0, 7); paid(await fund(ok, { seated, signs: seated }), 'rules at the floor');
});
test('#6157 a round of another federation than the wallet\'s: nothing is sent', async () => {
  // the player's own key for the federation of his main wallet (wallet-page.js inviteOf, kanban #7202), read once when the frame opens: another account,
  // as a frame already open reads it no more
  const mine = b32(0x5f), OWN = `arena.wallet.invite.${toHex(pageCurve.pointX(identitySecretFor(b32(10)))).slice(0, 16)}`; store.set(OWN, inviteForGuardians(mine, [{ url: 'wss://g.example/', peer: 0 }]));
  store.set(`arena.wallet.recovered.${toHex(mine).slice(0, 16)}.${toHex(sha256(walletSecretFor(b32(10), mine))).slice(0, 16)}`, '1');   // read back here before: not being restored
  try {
    await pair('0a');   // the frame opens in that federation
    const r = roundOf(), seated = r.drawn.slice(0, 7);
    kept(await fund(r, { seated, signs: NODES }), /another federation/, 'the fixture\'s federation');
    const own = roundOf({ federationId: mine }), sit = own.drawn.slice(0, 7);
    paid(await fund(own, { seated: sit, signs: sit }), 'the wallet\'s own');
  } finally { store.delete(OWN); await pair(); }
});
test('#6152 #6142 the pocket left as notes: the wallet connection pays nothing on top at the page\'s word', async () => {
  const r = roundOf(), seated = r.drawn.slice(0, 7); let relays = 0;
  globalThis.WebSocket = class { constructor() { relays++; throw new Error('no relay here'); } };
  const g = await fund(r, { seated, signs: seated }); paid(g, 'the pocket');
  await tell({ origin: HOST, source: parent, data: { proto: 'arena-wallet/1', id: 'p1', ask: 'pay', args: { round: toHex(r.rid), session: g.reply.scope.session, bolt11: BOLT11 } } });
  const said1 = said.find((m) => m.id === 'p1');
  assert.equal(said1.ok, false); assert.match(String(said1.why), /no wallet connection/); assert.equal(relays, 0, 'no relay was asked to pay');
});

// kanban #7935. The rounds of one table are drawn and
// seated by the table's first round, which the game's SIGNED manifest says; the frame held no manifest and drew each round by itself - other seats than the round's
let series = 0;
/** A later round of a table: `r` as the frame gets it, `sit` the seats of the table's first round, `own` who a draw of the round itself would name. */
function tableRound(game) {
  for (;;) {
    const r = roundOf({ gameId: idBytes(game), seriesId: b32(0x20 + (series += 1)), roundIndex: 3 });
    holdManifest(game.manifest); const anchor = tableAnchorOf(r.c); clearHeldGames(); assert.ok(anchor && !anchor.first, 'a later round of a table');
    const { headers, first } = world.testnet4, d = committeeFromChain({ contract: r.c, roundId: anchor.anchorId, headers, firstHeight: first, evidence: r.evidence, bond: bondSetFor('testnet4'), verify });
    assert.equal(d.ok, true, d.why);
    const drawn = d.drawn.settlement.map((k) => NODES.find((n) => hexOf(n) === toHex(k))), sit = drawn.slice(0, 7);
    if (sit.filter((n) => n !== A && r.drawn.includes(n)).length < 5) return { ...r, rid: anchor.anchorId, sit };   // a draw of the round itself finds too few of them
  }
}
test('#7935 a later round of a table, the game known by its signed manifest alone: the table\'s seats are asked, funded; the manifest is asked for once', async () => {
  const game = DUEL, r = tableRound(game), manifestAsks = [];
  paid(await fund(r, { seated: r.sit, signs: r.sit, manifest: () => game.hex, manifestAsks }), 'a table round');
  assert.ok(asked.every((n) => r.sit.includes(n)), 'only the table\'s seats are asked'); assert.ok(manifestAsks.length >= 1 && manifestAsks.length <= 3, 'three seats at most');
  const q = tableRound(game); holdManifest(game.manifest); manifestAsks.length = 0;
  paid(await fund(q, { seated: q.sit, signs: q.sit, manifest: () => game.hex, manifestAsks }), 'the next one'); assert.equal(manifestAsks.length, 0, 'held: not asked again');
  clearHeldGames();
});
test('#7935 seats that hand another game, one its developer did not sign, or junk are passed over; one honest seat is enough', async () => {
  const game = DUEL2, other = signManifestWithSeed({ ...BODY, gameName: 'other' }, DEV), r = tableRound(game), manifestAsks = [];
  const forged = game.hex.slice(0, -2) + (game.hex.endsWith('00') ? '01' : '00'), hand = (n) => [other.hex, forged, 'ffff', ''][n % 4];
  paid(await fund(r, { seated: r.sit, signs: r.sit, manifest: (n) => (n === 12 ? game.hex : hand(n)), manifestAsks }), 'the last seat asked is honest');
  clearHeldGames();
  const q = tableRound(game); kept(await fund(q, { seated: q.sit, signs: q.sit, manifest: hand, manifestAsks }), /signed by \d of the round's seats/, 'no seat hands it: as before, nothing is sent');
});
test('#7935 an ask for an old round of the same game is under way and finds nothing: the stake asks for its own round, funded', async () => {
  const game = DUEL, r = tableRound(game), real = globalThis.fetch; let let404 = null; const wait = new Promise((ok) => { let404 = ok; });
  const old = holdRoundGame({ gameId: idBytes(game), roundHex: toHex(b32(0xee)), nodes: ['http://node1'], fetcher: async () => { await wait; return new Response('this node holds no such round', { status: 404 }); } });
  globalThis.fetch = async (u, init) => { const x = await real(u, init); if (String(u).includes('/game-manifest')) let404(); return x; };
  const late = setTimeout(let404, 2000);
  try { paid(await fund(r, { seated: r.sit, signs: r.sit, manifest: () => game.hex, manifestAsks: [] }), 'its own ask'); assert.equal(await old, false); }
  finally { clearTimeout(late); globalThis.fetch = real; clearHeldGames(); }
});
