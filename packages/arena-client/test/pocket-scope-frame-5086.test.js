// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE SESSION KEY'S SCOPE IS CHECKED IN THE WALLET FRAME (ruling 14792 point 3, kanban #5086): every ask that moves a pocket (pay, pocket.return,
// pocket.spent) is refused unless the scope the frame signed stands for the player's identity key, names this pocket's session key and ticket,
// is unexpired where money goes out, and the paid amount stays within mostMsat. Real seat doors and real BIP-340 signatures, as in #4895.
import test from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import { walletFrameServer, savePockets, loadPockets, WALLET_FRAME_PROTO } from '../src/wallet-frame.js';
import { encodeRoundContract, roundId } from '../../arena-protocol/src/contracts.js';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';
import { pocketScopeDigest } from '../../arena-protocol/src/pocket.js';
import { openStore } from '../../arena-node/src/store.js';
import { Round } from '../../arena-node/src/round.js';
import { pocketTicketAsk } from '../../arena-node/src/pocket-door.js';
import { contractFor } from '../../arena-node/test/window-fixture.js';

const verify = (s, m, k) => schnorr.verify(s, m, k);
const key = (n) => { const sk = new Uint8Array(32).fill(n); return { sk, pk: schnorr.getPublicKey(sk), hex: toHex(schnorr.getPublicKey(sk)) }; };
const SEATS = [1, 2, 3, 4, 5, 6, 7].map(key);
const NOW = 1_800_000_000_000, CLOSE = NOW + 600000;
const SEAT1 = 'https://seat1.testnet.example';
const NODES = [{ node: SEATS[0].hex, endpoint: SEAT1 }];
const contract = { ...contractFor(SEATS.map((s) => s.pk), 600000n, ['http://x']), protocolVersion: 40, stakeMsat: 100_000n, entryCloseMs: BigInt(CLOSE) };
const rid = roundId(contract), ridHex = toHex(rid), hexContract = toHex(encodeRoundContract(contract));
const SESSION = 'ab'.repeat(32), STRANGER = 'cd'.repeat(32);
const player = key(40), other = key(41);
// BOLT 11's own testnet vector, 20 mBTC (2e9 msat): larger than any pocket here, so a pay that gets past the scope stops at the amount check
const INV_2MBTC = 'lntb20m1pvjluezsp5zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zygshp58yjmdan79s6qqdhdzgynm4zwqd5d7xmw5fk98klysy043l2ahrqspp5qqqsyqcyq5rqwzqfqqqsyqcyq5rqwzqfqqqsyqcyq5rqwzqfqypqfpp3x9et2e20v6pu37c5d9vax37wxq72un989qrsgqdj545axuxtnfemtpwkc45hx9d2ft7x04mt8q7y6t0k2dge9e7h8kpy9p34ytyslj3yu569aalz2xdk8xkd7ltxqld94u8h2esmsmacgpghe9k8';

function seats() {
  const doors = new Map();
  for (const s of SEATS) {
    const r = new Round(openStore(':memory:'), () => NOW); Object.defineProperty(r, 'pubkey', { value: s.pk });
    const bytes = encodeRoundContract(contract); r.get = (id) => (toHex(id) === ridHex ? { contract: bytes } : null);
    const census = { ok: true, entries: [{ pubkey: SEATS[0].pk, bondSats: 5000n }] };
    doors.set(`https://door-${s.hex.slice(0, 8)}`, (o) => pocketTicketAsk(o, { round: r, censusFor: () => census, sign: (d) => schnorr.sign(d, s.sk) }));
  }
  const fetcher = async (url, init) => { const got = doors.get(String(url).replace(/\/pocket-ticket$/, ''))(JSON.parse(init.body)); return { status: got.status, json: async () => got.body }; };
  return { fetcher, list: SEATS.map((s) => ({ pubkey: s.hex, endpoint: `https://door-${s.hex.slice(0, 8)}` })) };
}
function mainWallet(msat) {
  const w = { msat: BigInt(msat) };
  w.balanceMsat = async () => String(w.msat);
  w.sendEcash = async (m) => { w.msat -= BigInt(m); return JSON.stringify({ ecash: `notes:${m}` }); };
  w.receiveEcash = async (e) => { w.msat += BigInt(String(e).split(':')[1]); return JSON.stringify({ state: 'Success' }); };
  return w;
}
// a frame with a funded pocket for SESSION; `clock` moves the frame's time; NWC pays any amount it is asked (the frame's checks decide)
async function funded({ needMsat = 101_000n } = {}) {
  const s = seats(), paid = [], clock = { t: NOW };
  const f = walletFrameServer({ nodes: NODES, parentOrigin: SEAT1, wallet: mainWallet(3_000_000n), verify, fetcher: s.fetcher, now: () => clock.t,
    identity: { pubkey: player.pk, sign: (d) => schnorr.sign(d, player.sk) }, committeeOf: async () => ({ ok: true, seats: s.list }),
    nwc: { pay: async (b) => { paid.push(b); return 'preimage'; } } });
  const got = await ask(f, 'pocket.fund', { contract: hexContract, needMsat: String(needMsat), session: SESSION });
  assert.equal(got.ok, true, got.why);
  return { f, paid, clock, got };
}
const ask = (f, name, args = {}) => f.handle({ proto: WALLET_FRAME_PROTO, id: 'x', ask: name, args }, SEAT1);
// the "scope passed" signal: a 20 mBTC invoice reaches the amount check (more than the pocket's ticket) only once the scope stood
const payAsk = (f, session) => ask(f, 'pay', { round: ridHex, bolt11: INV_2MBTC, session });
const scopeSigned = (sc, signer) => toHex(schnorr.sign(pocketScopeDigest({ ...sc, session: fromHex(sc.session), ticketId: fromHex(sc.ticketId) }), signer.sk));

test('#5086 a proper scope passes: the right session key gets past the scope to the amount checks', async () => {
  const { f } = await funded();
  const r = await payAsk(f, SESSION);
  assert.match(r.why, /more than the pocket's ticket/, 'the scope stood; only the amount stopped it');
  assert.equal((await ask(f, 'pocket.spent', { round: ridHex, session: SESSION })).ok, true);
});

test('#5086 no scope: a pocket without the scope the player signed is refused for pay, return and spent', async () => {
  const { f, paid } = await funded();
  delete f.pockets.get(ridHex).scope;
  for (const [name, args] of [['pay', { bolt11: INV_2MBTC }], ['pocket.return', { ecash: 'notes:1000' }], ['pocket.spent', {}]]) {
    const r = await ask(f, name, { round: ridHex, session: SESSION, ...args });
    assert.equal(r.ok, false, name); assert.match(r.why, /no scope the player signed/, name);
  }
  assert.equal(paid.length, 0);
});

test('#5086 a stranger session key (or none) is refused for pay, return and spent', async () => {
  const { f, paid } = await funded();
  for (const session of [STRANGER, undefined, '', 'zz'.repeat(32)]) {
    for (const [name, args] of [['pay', { bolt11: INV_2MBTC }], ['pocket.return', { ecash: 'notes:1000' }], ['pocket.spent', {}]]) {
      const r = await ask(f, name, { round: ridHex, session, ...args });
      assert.equal(r.ok, false, `${name} ${session}`); assert.match(r.why, /not from that pocket's session key/);
    }
  }
  assert.equal(f.pockets.get(ridHex).state, 'funded', 'nothing marked');
  assert.equal(paid.length, 0);
});

test('#5086 an expired scope pays nothing; a scope signed by another key or for another ticket is refused', async () => {
  const a = await funded();
  const sc = a.f.pockets.get(ridHex).scope;
  // expired: a scope whose expiry is now, signed properly by the player (the pocket's own close is later)
  const short = { ...sc, expiryMs: String(NOW) }; short.sig = scopeSigned(short, player);
  a.f.pockets.get(ridHex).scope = short;
  assert.match((await payAsk(a.f, SESSION)).why, /scope does not stand: the scope has expired/);
  // another key signed it
  const forged = { ...sc }; forged.sig = scopeSigned(forged, other);
  a.f.pockets.get(ridHex).scope = forged;
  for (const [name, args] of [['pay', { bolt11: INV_2MBTC }], ['pocket.return', { ecash: 'notes:1000' }], ['pocket.spent', {}]]) {
    assert.match((await ask(a.f, name, { round: ridHex, session: SESSION, ...args })).why, /not signed by this player/, name);
  }
  // other ticket: properly signed by the player, but it names a ticket this pocket was not funded against
  const elsewhere = { ...sc, ticketId: 'ee'.repeat(32) }; elsewhere.sig = scopeSigned(elsewhere, player);
  a.f.pockets.get(ridHex).scope = elsewhere;
  assert.match((await payAsk(a.f, SESSION)).why, /scope names another ticket/);
  assert.equal(a.paid.length, 0);
});

test('#5086 over mostMsat: the scope caps what is paid even where the pocket amount is larger', async () => {
  const a = await funded();
  const p = a.f.pockets.get(ridHex);
  p.amountMsat = 5_000_000_000n;   // a pocket amount above the invoice; the scope still says 101000
  assert.match((await payAsk(a.f, SESSION)).why, /more than the scope allows/);
  assert.equal(a.paid.length, 0);
});

test('#5086 the scope is kept over a reload, so a reloaded frame still checks it', async () => {
  const { f } = await funded();
  const mem = new Map(), st = { getItem: (k) => (mem.has(k) ? mem.get(k) : null), setItem: (k, v) => mem.set(k, String(v)) };
  savePockets(st, f.pockets);
  const back = loadPockets(st, NOW).get(ridHex);
  assert.deepEqual(back.scope, f.pockets.get(ridHex).scope);
});

// THE GAP (analysis 16328): an ask carries no session-key signature, so any script of the node page's origin that knows the session key (it is
// public: the page sends it in pocket.fund) can name it and ask the frame to pay. Closing it needs a design choice (a session-key signature over
// each ask), proposed on #5086 for spec; until then this test is a todo and reports, not fails, the suite.
test('#5086 GAP: a pay ask that names the session key but carries no session-key signature is refused', { todo: 'needs the spec ruling on #5086 (session-key signature over each frame ask)' }, async () => {
  const { f } = await funded();
  const r = await payAsk(f, SESSION);   // no signature at all - any script of the origin can send this
  assert.match(r.why, /session key's signature/, `the frame went on to the amount checks: ${r.why}`);
});
