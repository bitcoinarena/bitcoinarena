// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// SEVEN GUARDIANS OF ONE FEDERATION OVER server.js'S OWN gatherLiquidity (kanban #6981, #6983), with the numbers of 2026-12-23: seats 3 and 4 are the two
// gateways, seats 1 and 2 the two liquidity providers, threshold 5. Every claim and list is really signed; only the wire is a stand-in.
import { readFileSync } from 'node:fs';
import { schnorr } from '@noble/curves/secp256k1.js';
import { signLiquiditySeating, standingLiquiditySeating, liquiditySeatingFrom } from '../../arena-protocol/src/liquidity-seating.js';
import * as LQ from '../../arena-protocol/src/liquidity.js';
import { signGatewayClaim, checkGatewayClaim } from '../../arena-protocol/src/gateway-claim.js';
import { seatingEpochAt } from '../../arena-protocol/src/gateway-seating.js';
import { dialEntryOf } from '../../arena-protocol/src/address-announcement.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { readSeatedGateways } from '../src/seated-gateways.js';
import { createLiquidityClaimsKept } from '../src/liquidity-claims-kept.js';
import { openStore } from '../src/store.js';

const { signLiquidityClaim, checkLiquidityClaim, bareLiquidityClaim = (c) => c } = LQ;   // sources from before #6983 have no bare form
export const src = readFileSync(new URL('../src/server.js', import.meta.url), 'utf8');
const from = src.indexOf('const gatherLiquidity = async () => {'), body = src.slice(from, src.indexOf('\n    };\n', from) + 7);
const NAMES = ['chainTip', 'fedRecords', 'addressBook', 'toHex', 'round', 'liquiditySeatings', 'ownLiquiditySeatings', 'getJson', 'checkGatewayClaim', 'checkLiquidityClaim', 'schnorrVerify',
  'chainTxOut', 'liquiditySeatingFrom', 'liquiditySaid', 'signLiquiditySeating', 'standingLiquiditySeating', 'schnorr', 'keepSeating', 'seatingEpochAt', 'dialEntryOf', 'gatewaySeatings', 'seatedGateways', 'readSeatedGateways', 'blockTimeAt', 'liquidityClaimsHeld', 'bareLiquidityClaim', 'liquidityClaimsKept'];
const makeGather = new Function(...NAMES, `const seatingKeepFrom = (epoch) => epoch - 6; let readingOldEpochs = false; const GATEWAY_EPOCH_BLOCKS = 144, liquidityHoldUntil = (e) => (e + 1) * 144 + 35, liquidityAnswersUntil = (e) => (e + 1) * 144 + 29;\n${body}\nreturn gatherLiquidity;`);
const verify = (s, m, k) => { try { return schnorr.verify(s, m, k); } catch { return false; } };

export const FID = 'f0'.repeat(32), FIRST = 'e0'.repeat(32), E = 1165, tipOf = (e) => (e + 1) * 144 + 5;
const LN = { 2: '02' + 'a3'.repeat(32), 3: '02' + 'b4'.repeat(32) };   // seats 3 and 4 are the two gateways
const FREE = [436492, 692139];
export const ATMS = 1798033000000;   // a claim's time in this world; an epoch's first block is an hour before it

export function world() {
  const w = { tip: tipOf(E - 1), silent: new Set(), gone: new Set(), feds: [FID], slow: null, mute: () => false, handedOn: null, entries: null, extra: null, noTime: false, noTip: null };
  const seats = w.seats = Array.from({ length: 7 }, (_, i) => { const secret = new Uint8Array(32).fill(0x61 + i), pubkey = schnorr.getPublicKey(secret);
    return { i, secret, pubkey, hex: toHex(pubkey), url: `https://s${i}.example`, own: new Map(), standing: new Map(), seated: new Map(), held: new Map(), said: [], signs: 0, db: openStore(':memory:') }; });
  const entries = seats.map((s) => ({ pubkey: s.pubkey, advert: { endpoint: s.url } }));
  const claimOf = (i) => signGatewayClaim({ node: seats[i].hex, federationId: FID, gatewayUrl: `https://gw${i}.example/`, lightningPubkey: LN[i], capacitySats: 1, pegInSats: 1, atMs: 1798030000000 }, (h) => schnorr.sign(h, seats[i].secret));
  const claims = { 2: claimOf(2), 3: claimOf(3) };
  const gatewaySeatings = new Map([E - 2, E - 1, E].map((e) => [`${FID}:${e}`, { seats: [seats[2].hex, seats[3].hex] }]));
  w.gatewaySeatings = gatewaySeatings;
  // `mute(p, i)`: provider p gives guardian i no answer; `handedOn`: what a guardian adds to the claims it hands on
  w.offer = (p, atMs = ATMS, freeSats = FREE[p]) => signLiquidityClaim({ node: seats[p].hex, lightningPubkey: '02' + 'c5'.repeat(32), freeSats, atMs, channels: [LN[2], LN[3]].map((peer) => ({ peer, capacitySats: '100000' })) }, (h) => schnorr.sign(h, seats[p].secret));
  const getJsonOf = (asker) => async (u, answered = null) => {
    const url = new URL(u), q = url.searchParams, s = seats.find((x) => u.startsWith(x.url)), at = `${q.get('federation')}:${Number(q.get('epoch'))}`;
    if (w.silent.has(s.i)) return null;
    if (w.slow && url.pathname === '/gateway-claim' && Number(q.get('epoch')) === E - 2 && q.get('node')) { w.asked = (w.asked || 0) + 1; await w.slow; }
    const say = (j) => { if (answered) answered(); return j; };
    if (url.pathname === '/gateway-claim' && q.get('node')) return say({ claims: ((s.seated.get(at) || {}).claims || {})[q.get('node')] || [] });
    if (url.pathname === '/gateway-claim') return say(w.gone.has(s.i) ? null : claims[s.i] || null);
    if (url.pathname === '/liquidity-claim' && q.has('held')) return say({ claims: [...(s.held.get(Number(q.get('held'))) || new Map()).values(), ...(w.handedOn ? w.handedOn(s.i, asker) : [])] });
    if (url.pathname === '/liquidity-claim') { if (s.i < 2 && w.mute(s.i, asker)) return null; const c = s.i < 2 ? w.offer(s.i) : null; return say(c && w.extra ? { ...c, ...w.extra } : c); }
    if (url.pathname === '/liquidity-seating') return say(q.get('standing') ? (s.standing.get(at) || {}).proof || null : s.own.get(at) || null);
    throw new Error(`asked ${u}`);
  };
  const fedRecords = { list: () => w.feds.map((federation) => ({ federation })), recordOf: () => ({ record: { threshold: 5, networkId: w.networkId } }), seatedGuardians: () => seats.map((s) => s.pubkey), censusNow: () => ({ ok: true, entries: w.entries || entries }) };
  w.all = entries;
  const start = (s) => { s.seated = new Map(); const kept = createLiquidityClaimsKept(s.db); s.held = kept.load(verify); s.pass = makeGather(async () => { if (w.noTip && w.noTip()) throw new Error('no tip'); return w.tip; }, fedRecords, { endpointOf: (e) => e.advert.endpoint }, toHex, { pubkey: s.pubkey, identity: { secret: s.secret } }, s.standing, s.own, getJsonOf(s.i),
    checkGatewayClaim, checkLiquidityClaim, verify, undefined, liquiditySeatingFrom, (f, e, what) => s.said.push(what), signLiquiditySeating, standingLiquiditySeating, schnorr, () => {}, seatingEpochAt, dialEntryOf,
    gatewaySeatings, s.seated, readSeatedGateways, async (h) => { if (h % 144 || w.noTime) throw new Error(`the time of block ${h}`); return ATMS - 3600000; }, s.held, bareLiquidityClaim, kept); };
  for (const s of seats) { const set = s.own.set.bind(s.own); s.own.set = (k, v) => { if (k === `${FID}:${E}`) s.signs++; return set(k, v); }; start(s); }
  w.start = start; w.pass = async (list) => { for (const i of list) await seats[i].pass(); };
  w.signed = (i) => { const l = seats[i].own.get(`${FID}:${E}`); return l ? FREE.map((_, p) => (l.providers.find((x) => x.node === seats[p].hex) || { weight: '-' }).weight).join(' ') : null; };
  w.stands = (i) => !!seats[i].standing.get(`${FID}:${E}`);
  return w;
}
export const ALL = [0, 1, 2, 3, 4, 5, 6];
