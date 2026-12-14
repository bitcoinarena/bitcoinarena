// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4766, from wf20 c1-longrun-census-2 (angle: restarts after long pauses). A guardian node's absence producer keeps last_seen_height across a
// restart (absence-producer.js load/save). Its last pass before it went down SAW every peer; the node was then down for 300 blocks
// (more than mainnet abandon_blocks 288; testnet4's is 12). At its first pass after the restart one peer is briefly not in the newest
// sessions (it restarts itself, or this node's guardian has not caught up): the producer signs AT ONCE an absence attestation
// "not seen since 100, at 400" - 300 blocks of absence this node never watched, while the peer was present all along. The
// attestation is posted to every seat and kept there (newest per attester); with threshold such attestations the peer is
// ABANDONED and slashed (§23A.4, abandonmentProof checks only the span).
// SAFE BEHAVIOUR (the file's own rule, line 35: "an attestation names no absence it did not watch"): a peer this node SAW at its last
// pass before a pause is not attested absent over the pause - its absence counts from where this node watched again.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import { taggedHash, toHex } from '../../arena-protocol/src/hash.js';
import { abandonmentProof } from '../../arena-protocol/src/absence.js';
import { MAINNET_CLOCKS } from '../../arena-protocol/src/federation-slash.js';
import { createAbsenceProducer } from '../src/absence-producer.js';

const key = (s) => { const secret = taggedHash('TEST/absence', new TextEncoder().encode(s)); return { secret, pub: schnorr.getPublicKey(secret) }; };
const verify = (sig, msg, pub) => { try { return schnorr.verify(sig, msg, pub); } catch { return false; } };
const nodes = [0, 1, 2, 3].map((i) => key(`node${i}`));
const peer = (i) => Uint8Array.from([2, ...taggedHash('TEST/peer', Uint8Array.of(i))]);
const fidBytes = taggedHash('TEST/fed', Uint8Array.of(1));
const fid = toHex(fidBytes);
const record = { federationId: fidBytes, threshold: 3, guardians: [0, 1, 2, 3].map((i) => ({ peerKey: peer(i), nodePubkey: nodes[i].pub })) };

test('a node down for 300 blocks does not attest, at its first pass back, 300 blocks of absence of a peer it last saw present', async () => {
  const w = { tip: 100, session: 50, gone: new Set(), goneAt: 0 };
  const status = async () => ({ federation: { session_count: w.session, status_by_peer: Object.fromEntries([0, 1, 2, 3].map((i) =>
    [String(i), { connection_status: w.gone.has(i) ? 'Disconnected' : 'Connected', last_contribution: w.gone.has(i) ? w.goneAt : w.session }])) } });
  const make = (i, extra) => createAbsenceProducer({ federationId: fid, ownPeerId: i, peerKeyOf: peer, status, height: async () => w.tip,
    attester: nodes[i].pub, sign: (h) => schnorr.sign(h, nodes[i].secret), every: 144, ...extra });
  const stored = new Map();
  const ps = [0, 1, 2].map((i) => make(i, { save: (v) => stored.set(i, JSON.parse(JSON.stringify(v))) }));
  for (const p of ps) { const r = await p.pass(); assert.deepEqual(r.seen.includes(3), true, 'peer 3 seen at 100'); }
  // the three attesters' host goes down at 100 and comes back at 400 (a long maintenance, a power cut); peer 3 ran all along and is
  // restarting just now - its newest contribution is two sessions back
  w.tip = 400; w.session = 200; w.gone.add(3); w.goneAt = 197;
  const back = [0, 1, 2].map((i) => make(i, { load: () => stored.get(i), save: () => {} }));
  const signed = (await Promise.all(back.map((p) => p.pass()))).flatMap((r) => r.signed);
  const proof = abandonmentProof(signed, { record, peerKey: peer(3), abandonBlocks: MAINNET_CLOCKS.abandonBlocks, verify });
  for (const a of signed) assert.ok(a.lastSeenHeight >= 400,
    `attested "peer 3 not seen since ${a.lastSeenHeight}" at ${a.height}: ${a.height - a.lastSeenHeight} blocks this node did not watch (it was down); `
    + `the three together make an abandonment proof: ${proof.ok ? `ok, since ${proof.sinceHeight}` : proof.why}`);
});
