// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE ARBITRATION SET ON AN ABANDONED ROW (§23A.5, RULED 2026-11-02, kanban #1058, #1059, #1062). A proof and a seat's listing are believed for nothing: a record short of its threshold, a row the
// record does not hold, and an output the node has no more are refused. A true one gives path B on the proof's hash, the federation in the hint, into the liquidation escrow, 5 of 7 signing.
// decideReturn takes the proof as any slash proof, and a seat serves it, the signed record in it, by that hash.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import { arbitrationMembers, judgeAbandoned, buildAbandonedSlash, memberSign, assemble } from '../src/arbiter.js';
import { federationRecords } from '../src/federation-records.js';
import { buildFederationRecord, encodeFederationRecord, federationRecordId, joinSignedRecord, GONE } from '../../arena-protocol/src/federation-record.js';
import { startsByCensusKey, encodeAbandonedProof, abandonedProofId } from '../../arena-protocol/src/abandoned-slash.js';
import { arbitrationCommitmentIn, escrowOutput } from '../../arena-protocol/src/arbitration-tx.js';
import { bondOutputKey, bondInternalKey } from '../../arena-protocol/src/bond-script.js';
import { NETWORK_ID_REGTEST } from '../../arena-protocol/src/genesis-ids.js';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';
import { tweakPoint, combine } from '../src/curve.js';

const set = arbitrationMembers('regtest');
const FED = new Uint8Array(32).fill(0x37), INVITE = `fed:${toHex(FED)}`, inviteFederationId = (inv) => fromHex(String(inv).split(':')[1]);
const SPEND = new Uint8Array(32).fill(0xcd), SINCE = 300, HEIGHT = 306, MATURITY = 250;
const nodes = Array.from({ length: 4 }, (_, i) => { const secret = new Uint8Array(32).fill(0x20 + i); return { secret, pubkey: schnorr.getPublicKey(secret), guardianKey: Uint8Array.from([2, ...new Uint8Array(32).fill(0x60 + i)]) }; });
const advertOf = (n, i) => ({ nodePubkey: n.pubkey, operatorId: `op${i}`, bondScriptTemplateVersion: 2, bondMaturityHeight: MATURITY, endpoint: `wss://seat-${i}.example`, guardianEndpoint: `wss://g${i}.example`, guardianOf: [{ federationId: FED, guardianKey: n.guardianKey }] });
const census = nodes.map((n, i) => ({ pubkey: n.pubkey, txid: new Uint8Array(32).fill(0xa0 + i), vout: 0, bondSats: 100000n, height: 120, advert: advertOf(n, i) }));
const seated = census.slice(0, 3);

function signed({ gone = [{ peerKey: nodes[3].guardianKey, sinceHeight: SINCE, kind: GONE.ABANDONED, proofRef: SPEND }], signers = nodes.slice(0, 3), invite = INVITE } = {}) {
  const guardians = nodes.map((n, i) => ({ nodePubkey: n.pubkey, peerKey: n.guardianKey, operatorId: `op${i}`, bondTxid: new Uint8Array(32).fill(0xa0 + i), bondVout: 0, bondSats: i === 3 ? 0n : 100000n, endpoint: `wss://g${i}.example` }));
  const record = buildFederationRecord({ federationId: FED, networkId: NETWORK_ID_REGTEST, invite, nominal: 4, guardians, gone, height: HEIGHT, reserveSats: 0n });
  const id = federationRecordId(record);
  return joinSignedRecord(encodeFederationRecord(record), signers.map((n) => ({ nodePubkey: n.pubkey, signature: schnorr.sign(id, n.secret) })));
}
const LEFT = { pubkey: nodes[3].pubkey, txid: new Uint8Array(32).fill(0xb3), vout: 1, bondSats: 20000n, height: 150, advert: advertOf(nodes[3], 3), why: 'that node\'s bonds sum to 20000' };
const SPENT = { pubkey: nodes[3].pubkey, txid: new Uint8Array(32).fill(0xa3), vout: 0, bondSats: 100000n, height: 120, spent: true, spentBy: { txid: toHex(SPEND), height: SINCE } };
const SIGNED = signed();
const proofOf = ({ federationId = FED, node = nodes[3], proofRef = SPEND, txid = LEFT.txid, vout = 1, record = SIGNED } = {}) => encodeAbandonedProof({ federationId, nodePubkey: node.pubkey, proofRef, txid, vout, record });
const judge = ({ record = SIGNED, ...over } = {}) => judgeAbandoned({ proofBytes: proofOf({ ...over, record }), census: seated, bonds: [...seated, SPENT, LEFT], networkId: NETWORK_ID_REGTEST, inviteFederationId, ...over });


/** A seat holding the signed record, reading the chain's census as server.js wires it. */
function seat({ bonds = async () => [...seated, SPENT, LEFT], record = signed(), tip = 340, ...over } = {}) {
  const n = nodes[0];
  const s = federationRecords({ round: { pubkey: n.pubkey, identity: { secret: n.secret }, db: { prepare: () => ({ all: () => [], get: () => ({ m: 0 }) }) } }, roster: { censusFor: () => ({ ok: false, why: 'none' }) }, inviteFor: () => null, networkId: NETWORK_ID_REGTEST,
    censusAt: async () => census, chainTip: async () => tip, bondsAt: bonds, store: { load: () => [{ federation: toHex(FED), record: toHex(record) }], save: () => {} }, ...over });
  return s;
}

import { encodeHaltAbandonedProof, haltAbandonedProofId } from '../../arena-protocol/src/halt-abandoned-slash.js';

// wf20-e0-longrun-custody-2 (2.0 audit, angle: state that grows over days of uptime; #1816 / #1532 bypass through the federation doors).
// PUT /slash/<id> with a HaltAbandonedProof (server.js -> federationRecords.takeHaltAbandonedProof -> keepProof = round.relayPut with no
// `accused` and no cap check) is kept when the record in it stands and SEATS the node - any federation's ordinary, public record does (no
// halt, no ABANDONED row needed). The observations are never verified at the door, nor counted, nor sized: only their 64-byte signature
// length is read. So a stranger re-wraps a public record with made-up txid/vout/observations into any number of distinct proofs, each
// up to the body limit, all kept in the relay store under the 'transcript' tally (accused IS NULL): past RELAY_MOST - RELAY_SLASH_RESERVE
// every honest transcript PUT gets 507, and the seat's disk fills. Safe: a proof whose observations are not signed (no halt proof stands
// on them) is not kept - an ordinary record and junk bytes do not grow the store.
test('audit-4827 (wf20-e0-longrun-custody-2): an ordinary record wrapped with junk halt observations is not kept, again and again', async () => {
  const kept = new Map();
  const plain = signed({ gone: [] });
  const s = seat({ record: plain, keepProof: (id, bytes) => kept.set(id, bytes), proofOf: (id) => kept.get(id) || null });
  await s.restore(inviteFederationId);
  const junkObs = (i) => Array.from({ length: 400 }, (_, j) => ({ federationId: FED, observer: new Uint8Array(32).fill(1 + (j % 200)), session: i, firstHeight: 1, height: 2,
    answering: [], signature: new Uint8Array(64) }));
  let took = 0;
  for (let i = 0; i < 30; i++) {
    const b = encodeHaltAbandonedProof({ federationId: FED, nodePubkey: nodes[0].pubkey, txid: new Uint8Array(32).fill(0x11), vout: i, record: plain, observations: junkObs(i) });
    const r = await s.takeHaltAbandonedProof(toHex(haltAbandonedProofId(b)), b, inviteFederationId);
    if (r.ok) took++;
  }
  const bytes = [...kept.values()].reduce((a, b) => a + b.length, 0);
  assert.equal(took, 0, `a stranger's 30 proofs over an ordinary record (no halt, no ABANDONED row), unsigned observations: ${took} taken, ${kept.size} kept (${bytes} bytes) in the relay store`);
});

// kanban #4827: on a seat that holds its census, junk observations are refused for what they are (no halt proven), and a true halt's
// abandonment proof - census seats' signed observations naming the guardian ABANDONED - is still kept and relayed.
import { signHaltObservation } from '../../arena-protocol/src/halt-proof.js';
test('kanban #4827: a true halt proof is still kept; junk observations are refused on the census, not just for want of one', async () => {
  const F = new Uint8Array(32).fill(0x3b), INV = `fed:${toHex(F)}`;
  const ns = Array.from({ length: 7 }, (_, i) => { const secret = new Uint8Array(32).fill(0x40 + i); return { secret, pubkey: schnorr.getPublicKey(secret), guardianKey: Uint8Array.from([2, ...new Uint8Array(32).fill(0x70 + i)]) }; });
  const gs = ns.slice(0, 4);
  const adv = (n, i) => ({ nodePubkey: n.pubkey, operatorId: `op${i}`, bondScriptTemplateVersion: 3, bondMaturityHeight: 9000, endpoint: `wss://seat-${i}.example`,
    ...(i < 4 ? { guardianEndpoint: `wss://g${i}.example`, guardianOf: [{ federationId: F, guardianKey: n.guardianKey }] } : {}) });
  const cen = ns.map((n, i) => ({ pubkey: n.pubkey, txid: new Uint8Array(32).fill(0xa0 + i), vout: 0, bondSats: 100000n, height: 120, advert: adv(n, i) }));
  const guardians = gs.map((n, i) => ({ nodePubkey: n.pubkey, peerKey: n.guardianKey, operatorId: `op${i}`, bondTxid: new Uint8Array(32).fill(0xa0 + i), bondVout: 0, bondSats: 100000n, endpoint: `wss://g${i}.example` }));
  const body = buildFederationRecord({ federationId: F, networkId: NETWORK_ID_REGTEST, invite: INV, nominal: 4, guardians, gone: [], height: 306, reserveSats: 0n });
  const rec = joinSignedRecord(encodeFederationRecord(body), gs.map((n) => ({ nodePubkey: n.pubkey, signature: schnorr.sign(federationRecordId(body), n.secret) })));
  const kept = new Map();
  const s = federationRecords({ round: { pubkey: ns[6].pubkey, identity: { secret: ns[6].secret }, db: { prepare: () => ({ all: () => [], get: () => ({ m: 0 }) }) } },
    roster: { censusFor: () => ({ ok: true, entries: cen }) }, newest: () => ({ rid: new Uint8Array(32).fill(9), contract: { censusHeight: 120, networkId: NETWORK_ID_REGTEST } }),
    inviteFor: () => null, networkId: NETWORK_ID_REGTEST, abandonBlocks: 10, keepProof: (id, b) => kept.set(id, b), proofOf: (id) => kept.get(id) || null,
    censusAt: async () => cen, chainTip: async () => 900, bondsAt: async () => cen, store: { load: () => [{ federation: toHex(F), record: toHex(rec) }], save: () => {} } });
  await s.restore(inviteFederationId);
  const junk = Array.from({ length: 14 }, (_, j) => ({ federationId: F, observer: ns[j % 7].pubkey, session: 1, firstHeight: 1, height: 20, answering: [], signature: new Uint8Array(64) }));
  const jb = encodeHaltAbandonedProof({ federationId: F, nodePubkey: gs[1].pubkey, txid: new Uint8Array(32).fill(0x11), vout: 0, record: rec, observations: junk });
  const j = await s.takeHaltAbandonedProof(toHex(haltAbandonedProofId(jb)), jb, inviteFederationId);
  console.log('  MEASURED audit-4827 junk:', JSON.stringify({ ok: j.ok, status: j.status, why: j.why }));
  assert.equal(j.ok, false); assert.notEqual(j.status, 503, 'refused on the census, not for want of one');
  const obs = ns.map((n, i) => signHaltObservation({ federationId: F, session: 10, firstHeight: 200, height: 212 + i, answering: [], observer: n.pubkey }, (h) => schnorr.sign(h, n.secret)));
  const tb = encodeHaltAbandonedProof({ federationId: F, nodePubkey: gs[1].pubkey, txid: cen[1].txid, vout: 0, record: rec, observations: obs });
  const t = await s.takeHaltAbandonedProof(toHex(haltAbandonedProofId(tb)), tb, inviteFederationId);
  console.log('  MEASURED audit-4827 true:', JSON.stringify({ ok: t.ok, status: t.status, why: t.why }));
  assert.equal(t.ok, true, `a true halt's abandonment proof is refused: ${t.why}`);
  assert.equal(kept.size, 1);
});

// kanban #6571: every federation proof door - a kept proof stays 180 days, so what no record, census seat or guardian signed is not in it,
// and it names a bond output of its node. A true one of each kind is still kept.
import { encodeBoundProof, boundProofId } from '../../arena-protocol/src/bound-slash.js';
import { encodeTheftProof, theftProofId } from '../../arena-protocol/src/theft-slash.js';
import { signSpentSet } from '../../arena-protocol/src/spent-set.js';
import { splitSignedRecord } from '../../arena-protocol/src/federation-record.js';
import { broadcastKeysHash } from '../src/broadcast-keys.js';

test('kanban #6571: bound, theft, halt and abandonment proofs are kept only when signed and naming a bond output of the node', async () => {
  const F = new Uint8Array(32).fill(0x3b), INV = `fed:${toHex(F)}`;
  const ns = Array.from({ length: 7 }, (_, i) => { const secret = new Uint8Array(32).fill(0x40 + i); return { secret, pubkey: schnorr.getPublicKey(secret), guardianKey: Uint8Array.from([2, ...new Uint8Array(32).fill(0x70 + i)]) }; });
  const gs = ns.slice(0, 4);
  const cen = ns.map((n, i) => ({ pubkey: n.pubkey, txid: new Uint8Array(32).fill(0xa0 + i), vout: 0, bondSats: 100000n, height: 120, advert: { nodePubkey: n.pubkey, operatorId: `op${i}`, bondScriptTemplateVersion: 3,
    bondMaturityHeight: 9000, endpoint: `wss://seat-${i}.example`, ...(i < 4 ? { guardianEndpoint: `wss://g${i}.example`, guardianOf: [{ federationId: F, guardianKey: n.guardianKey }] } : {}) } }));
  const guardians = gs.map((n, i) => ({ nodePubkey: n.pubkey, peerKey: n.guardianKey, operatorId: `op${i}`, bondTxid: new Uint8Array(32).fill(0xa0 + i), bondVout: 0, bondSats: 100000n, endpoint: `wss://g${i}.example` }));
  const body = buildFederationRecord({ federationId: F, networkId: NETWORK_ID_REGTEST, invite: INV, nominal: 4, guardians, gone: [], height: 306, reserveSats: 0n });
  const rec = joinSignedRecord(encodeFederationRecord(body), gs.map((n) => ({ nodePubkey: n.pubkey, signature: schnorr.sign(federationRecordId(body), n.secret) })));
  const split = splitSignedRecord(rec);
  const padded = joinSignedRecord(split.body, [...split.signatures, { nodePubkey: new Uint8Array(32).fill(9), signature: new Uint8Array(64).fill(1) }]);
  const kept = new Map();
  let verified = null;   // what this seat's session verifier answers
  const s = federationRecords({ round: { pubkey: ns[6].pubkey, identity: { secret: ns[6].secret }, db: { prepare: () => ({ all: () => [], get: () => ({ m: 0 }) }) } },
    roster: { censusFor: () => ({ ok: true, entries: cen }) }, newest: () => ({ rid: new Uint8Array(32).fill(9), contract: { censusHeight: 120, networkId: NETWORK_ID_REGTEST } }),
    inviteFor: () => null, networkId: NETWORK_ID_REGTEST, abandonBlocks: 10, keepProof: (id, b) => kept.set(id, b), proofOf: (id) => kept.get(id) || null, verifySessions: async () => verified,
    guardianKeysOf: async (f) => (f === toHex(F) ? gs.map((n) => n.guardianKey) : null),   // the config's keys, held here (kanban #8028)
    censusAt: async () => cen, chainTip: async () => 900, bondsAt: async () => cen, store: { load: () => [{ federation: toHex(F), record: toHex(rec) }], save: () => {} } });
  await s.restore(inviteFederationId);
  const put = (take, idOf, b) => s[take](toHex(idOf(b)), b, inviteFederationId);
  const obs = ns.map((n, i) => signHaltObservation({ federationId: F, session: 10, firstHeight: 200, height: 212 + i, answering: [], observer: n.pubkey }, (h) => schnorr.sign(h, n.secret)));
  const nobodys = { ...obs[0], observer: new Uint8Array(32).fill(5), signature: new Uint8Array(64) };
  const copy = signSpentSet({ federationId: F, session: 99, nonces: [], signer: gs[0].pubkey }, (h) => schnorr.sign(h, gs[0].secret));
  const bound = (over = {}) => encodeBoundProof({ federationId: F, nodePubkey: gs[0].pubkey, txid: cen[0].txid, vout: 0, record: rec, copy, observations: obs, ...over });
  for (const [what, over] of [['an unsigned copy', { copy: { ...copy, signature: new Uint8Array(64) } }], ['no halt', { observations: [nobodys] }], ['a junk observation beside the halt', { observations: [...obs, nobodys] }],
    ['an observation twice', { observations: [...obs, obs[0]] }], ['another output', { vout: 1 }], ['a junk signature row', { record: padded }]]) {
    assert.equal((await put('takeBoundProof', boundProofId, bound(over))).ok, false, what);
  }
  assert.equal(kept.size, 0);
  assert.deepEqual(await put('takeBoundProof', boundProofId, bound()), { ok: true, status: 201 });
  const theft = encodeTheftProof({ federationId: F, nodePubkey: gs[0].pubkey, txid: cen[0].txid, vout: 0, mark: { kind: 'inflation', height: 300, session: 0 }, record: rec, config: new Uint8Array(8).fill(1), firstSession: 0, sessions: [new Uint8Array(8).fill(2)] });
  assert.equal((await put('takeTheftProof', theftProofId, theft)).status, 503, 'no verifier here: ask again');
  verified = { federationMatches: true, sessions: 1, verified: 0, unverified: [0] };
  assert.equal((await put('takeTheftProof', theftProofId, theft)).status, 409);
  assert.equal(kept.size, 1);
  verified = { federationMatches: true, sessions: 1, verified: 1, unverified: [], broadcastKeysHash: broadcastKeysHash(ns.slice(3).map((n) => n.guardianKey)) };
  assert.equal((await put('takeTheftProof', theftProofId, theft)).status, 409, 'verified with other keys than the federation\'s');
  assert.equal(kept.size, 1);
  verified = { ...verified, broadcastKeysHash: broadcastKeysHash(gs.map((n) => n.guardianKey)) };
  assert.deepEqual(await put('takeTheftProof', theftProofId, theft), { ok: true, status: 201 });
  const halt = (over = {}) => encodeHaltAbandonedProof({ federationId: F, nodePubkey: gs[1].pubkey, txid: cen[1].txid, vout: 0, record: rec, observations: obs, ...over });
  for (const over of [{ vout: 7 }, { record: padded }, { observations: [...obs, nobodys] }]) assert.equal((await put('takeHaltAbandonedProof', haltAbandonedProofId, halt(over))).ok, false);
  assert.deepEqual(await put('takeHaltAbandonedProof', haltAbandonedProofId, halt()), { ok: true, status: 201 });
  assert.equal(kept.size, 3);
});
