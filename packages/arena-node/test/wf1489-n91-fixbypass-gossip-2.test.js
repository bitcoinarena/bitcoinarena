// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// wf1489 n91 fixbypass-gossip 2: a way around #3196 / #3208 ("EVERY CHECK HERE IS TOTAL ... a malformed answer is no signature, never an aborted
// pass", server.js gatherLiquidity / gatherSeatings) through the OTHER answer the same pass reads: a census node's GET /liquidity-claim.
// gatherLiquidity's signing step runs `checkLiquidityClaim(c, ...)` on every census node's claim with no try, and checkLiquidityClaim
// (arena-protocol liquidity.js) reads `x.peer` of each channel and `x.txid` of each coin - a claim with `channels: [null]` (or `funds: [null]`)
// throws a TypeError. One census node (role b: it only has to answer its own /liquidity-claim with its own key as `node`) so aborts the whole
// pass at every seated guardian, every 10 minutes: no guardian signs a liquidity seating for ANY federation, the standing pull for the other
// epochs never runs, and with no seating standing "the quarter is custody's" (server.js fee table) - every honest liquidity provider loses
// its share of every paid round's fee pool for as long as that one node answers so.
// Safe behaviour: a malformed claim is no claim (as a malformed seating is no signature since #3208); the honest provider is still listed and
// the guardians' list still stands.
// Driven as liquidity-seating-once.test.js drives it: server.js's own gatherLiquidity source, with stubbed seats, the real checkLiquidityClaim.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { schnorr } from '@noble/curves/secp256k1.js';
import { signLiquiditySeating, standingLiquiditySeating, liquiditySeatingFrom } from '../../arena-protocol/src/liquidity-seating.js';
import { checkLiquidityClaim, signLiquidityClaim } from '../../arena-protocol/src/liquidity.js';
import { checkGatewayClaim } from '../../arena-protocol/src/gateway-claim.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { seatingEpochAt } from '../../arena-protocol/src/gateway-seating.js';
import { dialEntryOf } from '../../arena-protocol/src/address-announcement.js';
import { setTagNetwork } from '../../arena-protocol/src/tag-switch.js';
setTagNetwork('testnet4');   // the tags its fixtures check are testnet4's: this process names its network (tag-switch.js, kanban #5012)

const src = readFileSync(new URL('../src/server.js', import.meta.url), 'utf8');
const from = src.indexOf('const gatherLiquidity = async () => {');
const body = src.slice(from, src.indexOf('\n    };\n', from) + 7);
const NAMES = ['chainTip', 'GATEWAY_EPOCH_BLOCKS', 'fedRecords', 'addressBook', 'toHex', 'round', 'liquiditySeatings', 'ownLiquiditySeatings', 'getJson',
  'checkGatewayClaim', 'checkLiquidityClaim', 'schnorrVerify', 'chainTxOut', 'provenFreeSats', 'messageCurve', 'liquiditySeatingFrom', 'liquiditySaid',
  'signLiquiditySeating', 'standingLiquiditySeating', 'schnorr', 'keepSeating', 'seatingEpochAt', 'dialEntryOf', 'gatewaySeatings', 'seatedGateways', 'readSeatedGateways'];   // 2.0: the epoch read and the dialed entry (#3743, #3919)
const makeGather = new Function(...NAMES, `const seatingKeepFrom = (epoch) => epoch - 6; let readingOldEpochs = false; const liquidityClaimsHeld = new Map(), liquidityHoldUntil = (e) => (e + 1) * 144 + 35, liquidityAnswersUntil = (e) => (e + 1) * 144 + 29, liquidityClaimsKept = { keep: () => {}, clean: () => {} }, bareLiquidityClaim = (c) => c;   // kanban #4386: #4459 keeps older epochs only for an open send (none here)
${body}\nreturn gatherLiquidity;`);

const verify = (s, m, k) => { try { return schnorr.verify(s, m, k); } catch { return false; } };
const fid = 'f0'.repeat(32), lnKey = '03' + '99'.repeat(32);
const keyed = (name, i, url) => { const secret = new Uint8Array(32).fill(0x31 + i); const pubkey = schnorr.getPublicKey(secret); return { name, secret, pubkey, hex: toHex(pubkey), url }; };
const guardians = ['A', 'B', 'C', 'D'].map((name, i) => keyed(name, i, `https://g${i}.example`));
const honest = keyed('P', 10, 'https://p0.example');
const liar = keyed('M', 11, 'https://m0.example');
const entries = [...guardians, honest, liar].map((x) => ({ pubkey: x.pubkey, advert: { endpoint: x.url } }));
// the honest provider's claim, signed by its node key: one channel of L to the federation's gateway, 612,345 sat free
const honestClaim = signLiquidityClaim({ node: honest.hex, lightningPubkey: '02' + '77'.repeat(32), freeSats: '612345', atMs: String(Date.now()),
  channels: [{ peer: lnKey, capacitySats: '100000' }] }, (h) => schnorr.sign(h, honest.secret));
// the liar's: its own key as `node`, one channel entry that is null - nothing signed at all
const liarClaim = { node: liar.hex, lightningPubkey: '02' + '88'.repeat(32), freeSats: '1', atMs: '1', channels: [null], signature: '00'.repeat(64) };

test('n91-2: one census node\'s /liquidity-claim with channels [null] aborts every guardian\'s liquidity gather (no list for any federation)', async () => {
  assert.equal(checkLiquidityClaim(honestClaim, verify).ok, true, 'precondition: the honest claim checks');
  const seats = guardians.map((g) => ({ g, own: new Map(), standing: new Map() }));
  const getJson = async (u) => {
    const seat = seats.find((s) => u.startsWith(s.g.url));
    if (seat && u.includes('/gateway-claim')) return { node: seat.g.hex, lightningPubkey: lnKey };
    if (seat && u.includes('/liquidity-seating?')) { const q = new URL(u).searchParams; return seat.own.get(`${q.get('federation')}:${Number(q.get('epoch'))}`) || null; }
    if (u.startsWith(honest.url) && u.endsWith('/liquidity-claim')) return honestClaim;
    if (u.startsWith(liar.url) && u.endsWith('/liquidity-claim')) return liarClaim;
    return null;
  };
  const fedRecords = { list: () => [{ federation: fid }], recordOf: () => ({ record: { threshold: 3 } }), seatedGuardians: () => guardians.map((g) => g.pubkey), censusNow: () => ({ ok: true, entries }) };
  for (const s of seats) s.pass = makeGather(async () => 144 * 1091 + 5, 144, fedRecords, { endpointOf: (e) => e.advert.endpoint }, toHex, { pubkey: s.g.pubkey, identity: { secret: s.g.secret } },
    s.standing, s.own, getJson, () => ({ ok: true }), checkLiquidityClaim, verify, undefined, null, null, liquiditySeatingFrom, () => {},
    signLiquiditySeating, standingLiquiditySeating, schnorr, () => {}, seatingEpochAt, dialEntryOf, new Map(), new Map(), async () => ({ ok: false, why: 'none' }));   // kanban #4330 step 2: no standing gateway seating here
  const errors = [];
  // two passes, as the gather runs every pass: the first guardians to sign read the others' lists on the next one (kanban #4348)
  for (let pass = 0; pass < 2; pass++) for (const s of seats) { try { await s.pass(); } catch (e) { errors.push(`${s.g.name}: ${String(e.message).slice(0, 80)}`); } }
  const k = `${fid}:1090`;
  const facts = { errors, signed: seats.map((s) => `${s.g.name}:${s.own.get(k) ? s.own.get(k).providers.length : 'none'}`),
    standing: seats.map((s) => `${s.g.name}:${s.standing.get(k) ? s.standing.get(k).providers.map((p) => p.node.slice(0, 8)).join(',') : 'none'}`) };
  console.log('  FACTS (n91-2):', JSON.stringify(facts));
  assert.deepEqual(errors, [], `one census node's malformed liquidity claim threw out of gatherLiquidity: ${JSON.stringify(facts)}`);
  assert.ok(seats.every((s) => s.standing.get(k) && s.standing.get(k).providers.some((p) => p.node === honest.hex)),
    `the honest provider's liquidity seating does not stand at every guardian: ${JSON.stringify(facts)}`);
});

// the same pass, the other claim it reads: a SEATED guardian's GET /gateway-claim whose gatewayUrl is a JSON object with an own "toString" key -
// the #3196 trick - makes checkGatewayClaim's regex test throw ("Cannot convert object to primitive value"), again outside any try
test('n91-2b: one seated guardian\'s /gateway-claim with an own "toString" key aborts every other guardian\'s liquidity gather', async () => {
  const seats = guardians.map((g) => ({ g, own: new Map(), standing: new Map() }));
  const getJson = async (u) => {
    const seat = seats.find((s) => u.startsWith(s.g.url));
    if (seat && seat.g.name === 'D' && u.includes('/gateway-claim')) return { node: seat.g.hex, federationId: fid, gatewayUrl: { toString: 'x' } };
    if (seat && u.includes('/gateway-claim')) return null;
    if (u.startsWith(honest.url) && u.endsWith('/liquidity-claim')) return honestClaim;
    return null;
  };
  const fedRecords = { list: () => [{ federation: fid }], recordOf: () => ({ record: { threshold: 3 } }), seatedGuardians: () => guardians.map((g) => g.pubkey), censusNow: () => ({ ok: true, entries }) };
  const errors = [];
  for (const s of seats.slice(0, 3)) {
    const pass = makeGather(async () => 144 * 1091 + 5, 144, fedRecords, { endpointOf: (e) => e.advert.endpoint }, toHex, { pubkey: s.g.pubkey, identity: { secret: s.g.secret } },
      s.standing, s.own, getJson, checkGatewayClaim, checkLiquidityClaim, verify, undefined, null, null, liquiditySeatingFrom, () => {},
      signLiquiditySeating, standingLiquiditySeating, schnorr, () => {}, seatingEpochAt, dialEntryOf, new Map(), new Map(), async () => ({ ok: false, why: 'none' }));   // kanban #4330 step 2: no standing gateway seating here
    try { await pass(); } catch (e) { errors.push(`${s.g.name}: ${String(e.message).slice(0, 80)}`); }
  }
  console.log('  FACTS (n91-2b):', JSON.stringify({ errors }));
  assert.deepEqual(errors, [], `one seated guardian's malformed gateway claim threw out of gatherLiquidity at the other guardians: ${JSON.stringify(errors)}`);
});
