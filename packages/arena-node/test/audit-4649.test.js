// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4649 (audit wf20 d0-outsider-halt-3): a BOUND proof (§5A.3 offence row, #1262/#1269) slashes a guardian whose spent-set copy names a session above "the halt's bound" (the halt
// proof's session + 1). The halt proof is made of whatever signed census-seat observations the FILER puts in, and this seat's word on it
// (federation-records.js boundVerdict -> proof-judge.js -> every census-key holder's slash-start check, and the seat's own pass for a proof PUT to /slash/<id>)
// passes NO later session (haltAbandonedVerdict passes this seat's own halts.seen session; boundVerdict does not). So a stranger keeps the seats' signed
// observations of an old STALL the federation recovered from (session 10, served at GET /halt-observations while it lasted), and when the federation later
// halts for real at session 40 pairs them with an honest guardian's published copy (session 40, at GET /liquidations): bound 11 < 40, verdict true - the
// honest guardian's template-3 bond is started.
// SAFE: a halt this seat has seen the federation move past (a session after it) is no halt a bound proof can stand on.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import { federationRecords } from '../src/federation-records.js';
import { buildFederationRecord, encodeFederationRecord, federationRecordId, joinSignedRecord } from '../../arena-protocol/src/federation-record.js';
import { encodeBoundProof } from '../../arena-protocol/src/bound-slash.js';
import { signHaltObservation } from '../../arena-protocol/src/halt-proof.js';
import { signSpentSet } from '../../arena-protocol/src/spent-set.js';
import { NETWORK_ID_REGTEST } from '../../arena-protocol/src/genesis-ids.js';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';
import { decodeBoundProof } from '../../arena-protocol/src/bound-slash.js';
import { boundProofId } from '../../arena-protocol/src/bound-slash.js';
import { boundSlashStands } from '../../arena-protocol/src/bound-slash.js';

const FED = new Uint8Array(32).fill(0x3b), INVITE = `fed:${toHex(FED)}`, inviteFederationId = (inv) => fromHex(String(inv).split(':')[1]);
const HEIGHT = 306, TIP = 900;
const nodes = Array.from({ length: 7 }, (_, i) => { const secret = new Uint8Array(32).fill(0x40 + i); return { secret, pubkey: schnorr.getPublicKey(secret), guardianKey: Uint8Array.from([2, ...new Uint8Array(32).fill(0x70 + i)]) }; });
const gs = nodes.slice(0, 4);
const advertOf = (n, i) => ({ nodePubkey: n.pubkey, operatorId: `op${i}`, bondScriptTemplateVersion: 3, bondMaturityHeight: 9000, endpoint: `wss://seat-${i}.example`,
  ...(i < 4 ? { guardianEndpoint: `wss://g${i}.example`, guardianOf: [{ federationId: FED, guardianKey: n.guardianKey }] } : {}) });
const census = nodes.map((n, i) => ({ pubkey: n.pubkey, txid: new Uint8Array(32).fill(0xa0 + i), vout: 0, bondSats: 100000n, height: 120, advert: advertOf(n, i) }));
const guardians = gs.map((n, i) => ({ nodePubkey: n.pubkey, peerKey: n.guardianKey, operatorId: `op${i}`, bondTxid: new Uint8Array(32).fill(0xa0 + i), bondVout: 0, bondSats: 100000n, endpoint: `wss://g${i}.example` }));
const recordBody = buildFederationRecord({ federationId: FED, networkId: NETWORK_ID_REGTEST, invite: INVITE, nominal: 4, guardians, gone: [], height: HEIGHT, reserveSats: 0n });
const SIGNED = joinSignedRecord(encodeFederationRecord(recordBody), gs.map((n) => ({ nodePubkey: n.pubkey, signature: schnorr.sign(federationRecordId(recordBody), n.secret) })));

const seat = () => federationRecords({ round: { pubkey: nodes[6].pubkey, identity: { secret: nodes[6].secret }, db: { prepare: () => ({ all: () => [], get: () => ({ m: 0 }) }) } },
  roster: { censusFor: () => ({ ok: true, entries: census }) }, newest: () => ({ rid: new Uint8Array(32).fill(9), contract: { censusHeight: 120, networkId: NETWORK_ID_REGTEST } }),
  inviteFor: () => null, networkId: NETWORK_ID_REGTEST, abandonBlocks: 10,
  censusAt: async () => census, chainTip: async () => TIP, bondsAt: async () => census, store: { load: () => [{ federation: toHex(FED), record: toHex(SIGNED) }], save: () => {} } });

test('kanban #4649: a stall the federation recovered from does not make an honest guardian\'s later spent-set copy "above the halt\'s bound"', async () => {
  const s = seat();
  await s.restore(inviteFederationId);
  // the OLD STALL: every census seat signed that it saw no session past 10 for abandon_blocks (heights 200..215); the federation then went on
  const stale = nodes.map((n, i) => signHaltObservation({ federationId: FED, session: 10, firstHeight: 200, height: 212 + i, answering: [], observer: n.pubkey }, (h) => schnorr.sign(h, n.secret)));
  // the REAL halt, much later: guardian 1 honestly publishes its copy of the spent set as of the last session it holds, 40
  const copy = signSpentSet({ federationId: FED, session: 40, nonces: [], signer: gs[1].pubkey }, (m) => schnorr.sign(m, gs[1].secret));
  const bytes = encodeBoundProof({ federationId: FED, nodePubkey: gs[1].pubkey, txid: census[1].txid, vout: 0, record: SIGNED, copy, observations: stale });
  // this seat itself has seen the federation at session 41 (halts.seen), as haltAbandonedVerdict is told
  const v = await s.boundVerdict(bytes, inviteFederationId, null, () => 41);
  console.log('  MEASURED audit-4649:', JSON.stringify({ verdict: v.verdict, why: v.why }));
  assert.notEqual(v.verdict, true, `an honest guardian's copy at session 40 is slashed on a recovered stall at session 10: ${v.why}`);
});

// kanban #6725: ONE BOUND PROOF COSTS NO MORE SIGNATURE CHECKS THAN THE CENSUS SEATS CAN SIGN.
{
const FED = new Uint8Array(32).fill(0x3b), INVITE = `fed:${toHex(FED)}`, inviteFederationId = (inv) => fromHex(String(inv).split(':')[1]);
const nodes = Array.from({ length: 7 }, (_, i) => { const secret = new Uint8Array(32).fill(0x40 + i); return { secret, pubkey: schnorr.getPublicKey(secret), guardianKey: Uint8Array.from([2, ...new Uint8Array(32).fill(0x70 + i)]) }; });
const gs = nodes.slice(0, 4);
const advertOf = (n, i) => ({ nodePubkey: n.pubkey, operatorId: `op${i}`, bondScriptTemplateVersion: 3, bondMaturityHeight: 9000, endpoint: `wss://seat-${i}.example`,
  ...(i < 4 ? { guardianEndpoint: `wss://g${i}.example`, guardianOf: [{ federationId: FED, guardianKey: n.guardianKey }] } : {}) });
const census = nodes.map((n, i) => ({ pubkey: n.pubkey, txid: new Uint8Array(32).fill(0xa0 + i), vout: 0, bondSats: 100000n, height: 120, advert: advertOf(n, i) }));
const guardians = gs.map((n, i) => ({ nodePubkey: n.pubkey, peerKey: n.guardianKey, operatorId: `op${i}`, bondTxid: new Uint8Array(32).fill(0xa0 + i), bondVout: 0, bondSats: 100000n, endpoint: `wss://g${i}.example` }));
const body = buildFederationRecord({ federationId: FED, networkId: NETWORK_ID_REGTEST, invite: INVITE, nominal: 4, guardians, gone: [], height: 306, reserveSats: 0n });
const RECORD = joinSignedRecord(encodeFederationRecord(body), gs.map((n) => ({ nodePubkey: n.pubkey, signature: schnorr.sign(federationRecordId(body), n.secret) })));
const seat = async (kept = new Map()) => {
  const s = federationRecords({ round: { pubkey: nodes[6].pubkey, identity: { secret: nodes[6].secret }, db: { prepare: () => ({ all: () => [], get: () => ({ m: 0 }) }) } },
    roster: { censusFor: () => ({ ok: true, entries: census }) }, newest: () => ({ rid: new Uint8Array(32).fill(9), contract: { censusHeight: 120, networkId: NETWORK_ID_REGTEST } }),
    inviteFor: () => null, networkId: NETWORK_ID_REGTEST, abandonBlocks: 10, keepProof: (id, b) => kept.set(id, b), proofOf: (id) => kept.get(id) || null,
    censusAt: async () => census, chainTip: async () => 900, bondsAt: async () => census, store: { load: () => [{ federation: toHex(FED), record: toHex(RECORD) }], save: () => {} } });
  await s.restore(inviteFederationId);
  return s;
};
// what a stranger can write: a real observer's public key, a made-up signature with an r that is on the curve
const JUNK = schnorr.sign(new Uint8Array(32).fill(1), new Uint8Array(32).fill(0x55));
const junkObs = (n) => Array.from({ length: n }, (_, j) => ({ federationId: FED, observer: nodes[j % 7].pubkey, session: 1, firstHeight: 1, height: 20, answering: [], signature: JUNK }));

test('n30-crypto-halt 3: one bound proof costs a seat no more signature checks than the census seats can sign', async () => {
  const s = await seat();
  // one guardian signs a copy of its own (it accuses itself; the verdict is false and costs it nothing) and repeats junk observations of public seat keys
  const copy = signSpentSet({ federationId: FED, session: 40, nonces: [], signer: gs[1].pubkey }, (m) => schnorr.sign(m, gs[1].secret));
  const make = (n) => encodeBoundProof({ federationId: FED, nodePubkey: gs[1].pubkey, txid: census[1].txid, vout: 0, record: RECORD, copy, observations: junkObs(n) });
  const small = make(14), big = make(2000);
  const time = async (b) => { const t = performance.now(); const v = await s.boundVerdict(b, inviteFederationId, null, () => null); return { ms: Math.round(performance.now() - t), verdict: v.verdict, why: v.why }; };
  await time(small);
  const a = await time(small), z = await time(big);
  let checks = 0;
  const p = decodeBoundProof(big);
  boundSlashStands({ record: body, proof: p, verify: (sig, m, k) => { checks++; try { return schnorr.verify(sig, m, k); } catch { return false; } }, censusSeats: nodes.map((n) => n.pubkey), abandonBlocks: 10, laterSession: null, bonds: census, atHeight: 900 });
  console.log('  MEASURED 3:', JSON.stringify({ small: { bytes: small.length, ...a }, big: { bytes: big.length, ...z }, checks, bodyLimitObservations: Math.floor(8 * 1048576 / ((big.length - small.length) / 1986)) }));
  assert.ok(checks <= 2 * nodes.length + 8 + 1, `${checks} signature checks in one synchronous run (${z.ms} ms) for a ${big.length}-byte proof; 7 census seats can sign`);
});
}
