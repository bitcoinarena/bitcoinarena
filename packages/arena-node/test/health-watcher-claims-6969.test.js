// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// kanban #6969: a gateway claim renewed without its Lightning-key proof ended as success and nobody was told. Once an hour the health
// watcher reads each seated claim at its seat and says one that has no proof, holds too little e-cash or is no longer renewed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { schnorr, secp256k1 } from '@noble/curves/secp256k1.js';
import { config, assess, alertsDue, markAlerted, gather } from '../tools/health-watcher.mjs';
import { claimsConfig, readClaims, judgeClaim, claimsLine } from '../tools/health-watcher-claims.mjs';
import { signGatewayClaim, gatewayLnProofMessage, lightningMessageDigest, zbase32Encode } from '../../arena-protocol/src/gateway-claim.js';
import { toHex } from '../../arena-protocol/src/hash.js';

const NOW = Date.UTC(2026, 11, 23, 13, 0, 0);
const MIN = 60000;
const FID = 'ab'.repeat(32);
const ENV = { HW_STATE: '/nonexistent/hw.json', HW_CLAIMS: `A,${FID},seat 3=http://s3,seat 4=http://s4/` };
const CFG = config(ENV, []);
const secret = new Uint8Array(32).fill(1), lnSecret = new Uint8Array(32).fill(7);
const node = toHex(schnorr.getPublicKey(secret)), lnKey = toHex(secp256k1.getPublicKey(lnSecret, true));
const URL_ = 'https://gw.example/';
const lndSign = (message) => { const r = secp256k1.sign(lightningMessageDigest(message), lnSecret, { prehash: false, format: 'recovered' });
  return zbase32Encode(Uint8Array.from([31 + r[0], ...r.slice(1)])); };
const claim = ({ proof = true, pegInSats = 216001, ageMin = 5, at = NOW, federationId = FID } = {}) => signGatewayClaim({ node, federationId, gatewayUrl: URL_,
  lightningPubkey: lnKey, capacitySats: 1000000, pegInSats, atMs: at - ageMin * MIN, inboundSats: 500000, outboundSats: 500000, lightningAddr: '', outsideInboundSats: 500000,
  ...(proof ? { lightningProof: lndSign(gatewayLnProofMessage(node, federationId, URL_)) } : {}) }, (h) => schnorr.sign(h, secret));
const seats = CFG.claims.seats;
const read = (i, c) => ({ ...seats[i], claim: c });
const facts = (claims, nowMs = NOW) => ({ nowMs, load: [1, 1, 1], seats: [], units: {}, lists: [], games: [], duty: [], pending: [], answering: [], minerc: null, claims });
const gw = (r) => r.problems.filter((p) => p.key.startsWith('claim-'));
const gwDue = (due) => due.filter((a) => a.key.startsWith('claim-')).map((a) => `${a.kind} ${a.key}`);
/** Passes over one kept state, the posted alerts marked as the watcher marks them. */
const runner = () => { let st = {}; return (claims, at) => { const r = assess(facts(claims, at), st, CFG); st = r.state;
  const due = alertsDue(r.problems, st, CFG, at); for (const a of due) markAlerted(st, a, r.problems, at); return { r, due: gwDue(due), st }; }; };

test('#6969 config: one entry per seat, hourly, 50,000 sat and 30 minutes unless said; empty is off', () => {
  const c = claimsConfig(ENV);
  assert.deepEqual(c.seats.map((s) => [s.id, s.url]), [['A:seat 3', 'http://s3'], ['A:seat 4', 'http://s4']]);
  assert.deepEqual([c.everyMs / MIN, c.minSats, c.maxAgeMs / MIN], [60, 50000, 30]);
  assert.deepEqual(claimsConfig({}).seats, []);
});

test('#6969 a proved, funded, fresh claim: nothing', () => {
  assert.deepEqual(judgeClaim(seats[0], claim(), NOW, CFG.claims), []);
});

test('#6969 each fault by name', () => {
  const kinds = (c) => judgeClaim(seats[0], c, NOW, CFG.claims).map((f) => f.kind);
  assert.deepEqual(kinds(null), ['none']);
  assert.deepEqual(kinds(claim({ proof: false })), ['proof']);
  assert.deepEqual(kinds(claim({ pegInSats: 43800 })), ['low']);
  assert.deepEqual(kinds(claim({ pegInSats: 50000 })), []);
  assert.deepEqual(kinds(claim({ ageMin: 31 })), ['old']);
  assert.deepEqual(kinds({ ...claim(), pegInSats: '999999' }), ['bad']);
  assert.deepEqual(kinds(claim({ federationId: 'cd'.repeat(32) })), ['bad']);
});

test('#6969 no proof: alerted on the second read, with the seat and the federation', () => {
  const pass = runner(), bad = () => [read(0, claim({ proof: false })), read(1, claim())];
  const one = pass(bad(), NOW);
  assert.deepEqual(one.due, []);
  assert.equal(one.st.gwClaims['A:seat 3'].again, true);
  const two = pass([read(0, claim({ proof: false, at: NOW + 3 * MIN }))], NOW + 3 * MIN);
  assert.deepEqual(two.due, ['new claim-proof:A:seat 3']);
  assert.match(gw(two.r)[0].title, /^federation A, seat 3: the claim carries no Lightning-key proof \(from protocol 42 it is not seated\)$/);
});

test('#6969 between two reads the last one stands and does not grow old; a good read resolves after two passes', () => {
  const pass = runner();
  pass([read(0, claim({ pegInSats: 6080 })), read(1, claim())], NOW);
  assert.deepEqual(pass([read(0, claim({ pegInSats: 6080, at: NOW + 3 * MIN }))], NOW + 3 * MIN).due, ['new claim-low:A:seat 3']);
  for (const min of [30, 45, 58]) {
    const q = pass([], NOW + min * MIN);
    assert.deepEqual(gw(q.r).map((p) => p.key), ['claim-low:A:seat 3']);
  }
  assert.deepEqual(pass([read(0, claim({ at: NOW + 63 * MIN })), read(1, claim({ at: NOW + 63 * MIN }))], NOW + 63 * MIN).due, []);
  assert.deepEqual(pass([], NOW + 66 * MIN).due, ['resolved claim-low:A:seat 3']);
});

test('#6969 a seat that does not answer is UNKNOWN and keeps its open alert', () => {
  const pass = runner();
  pass([read(0, claim({ proof: false })), read(1, claim())], NOW);
  pass([read(0, claim({ proof: false, at: NOW + 3 * MIN }))], NOW + 3 * MIN);
  const deaf = [{ ...seats[0], error: 'timed out' }];
  assert.deepEqual(pass(deaf, NOW + 63 * MIN).due, []);
  const two = pass(deaf, NOW + 66 * MIN);
  assert.deepEqual(two.due.filter((x) => x.startsWith('new')), ['new claim-unread:A:seat 3']);
  assert.ok(two.st.alerts['claim-proof:A:seat 3']);
});

test('#6969 gather reads once an hour, a finding again on the next pass until it is seen twice', async () => {
  const asked = [];
  let n = 0;
  const io = { loadavg: async () => [1, 1, 1], identity: async () => ({ ok: true }), units: async () => ({}), get: async () => ({ ok: false }), minercCheck: async () => null,
    claims: async (list) => { asked.push(list.map((s) => s.seat)); n++; const at = NOW + [0, 3, 63][n - 1] * MIN;
      return list.map((s) => ({ ...s, claim: claim({ at, proof: s.seat !== 'seat 3' }) })); } };
  let st = {};
  for (const min of [0, 3, 6, 30, 63]) { const f = await gather(io, CFG, st, NOW + min * MIN); st = assess(f, st, CFG).state; }
  assert.deepEqual(asked, [['seat 3', 'seat 4'], ['seat 3'], ['seat 3', 'seat 4']]);
});

test('#6969 the read: the seat door, 404 is no claim, another answer or none is UNKNOWN', async () => {
  const urls = [];
  const fetchFn = async (url) => { urls.push(url); if (url.startsWith('http://s3')) return { status: 404 }; throw new Error('no route'); };
  const got = await readClaims(fetchFn, seats);
  assert.deepEqual(urls, [`http://s3/gateway-claim?federation=${FID}`, `http://s4/gateway-claim?federation=${FID}`]);
  assert.deepEqual(got.map((r) => [r.claim, r.error]), [[null, undefined], [undefined, 'no route']]);
  assert.equal((await readClaims(async () => ({ status: 500 }), seats))[0].error, 'HTTP 500');
  assert.equal(claimsLine(got, CFG.claims), 'A seat 3 none; A seat 4 UNKNOWN');
});
