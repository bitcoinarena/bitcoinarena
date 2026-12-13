// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// wf20 d2 outsider/halt 1: POST /guardian-halt-observations (halts.takeGuardian) has neither the #1819 bound (a list no longer than the
// record's guardians) nor the #3046 tip bound that POST /halt-observations (take) has. One seated guardian's node signs views naming
// 100,000 made-up peers at ever higher heights (up to 2^32-1): each is kept, persisted (the whole halts file rewritten) and served.
// Safe behaviour: such a view is refused, as a seat's observation is.
// (kanban #4793)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import { taggedHash, toHex } from '../../arena-protocol/src/hash.js';
import { createHalts } from '../src/halts.js';
import { signGuardianHaltObservation, encodeGuardianHaltObservation } from '../../arena-protocol/src/halt-proof.js';

const key = (s) => { const secret = taggedHash('TEST/wf20d2', new TextEncoder().encode(s)); return { secret, pub: schnorr.getPublicKey(secret) }; };
const verify = (sig, msg, pub) => { try { return schnorr.verify(sig, msg, pub); } catch { return false; } };
const peer = (i) => Uint8Array.from([3, ...taggedHash('TEST/wf20d2-peer', new TextEncoder().encode(String(i)))]);
const federationId = taggedHash('TEST/wf20d2-fed', Uint8Array.of(1));
const fid = toHex(federationId);
const gnodes = [0, 1, 2, 3].map((i) => key(`gnode${i}`));
const record = { federationId, guardians: [0, 1, 2, 3].map((i) => ({ peerKey: peer(i), nodePubkey: gnodes[i].pub, endpoint: `wss://g${i}` })), gone: [] };
const records = { list: () => [{ federation: fid }], recordOf: (f) => (f === fid ? { record, status: 'CRITICAL', height: 1 } : null) };
const asJson = (o) => ({ observation: toHex(encodeGuardianHaltObservation(o)), signature: toHex(o.signature) });

test('a guardian\'s halt view naming more peers than its record lists, or a height far past the seat\'s tip, is refused (as take() refuses a seat\'s)', async () => {
  let written = 0, saves = 0;
  const halts = createHalts({ records, censusSeats: () => [], clocks: { abandonBlocks: 10 }, verify, sign: () => new Uint8Array(64), ownKey: new Uint8Array(32),
    height: async () => 200, ask: async () => 41, load: () => null, save: (v) => { saves++; written += JSON.stringify(v).length; } });
  await halts.refreshTip();   // the door reads the tip first (tip 200)
  const junk = Array.from({ length: 20000 }, (_, i) => peer(`junk${i}`));
  const results = [];
  for (const h of [300, 10_000, 0xffffffff]) {
    const o = signGuardianHaltObservation({ federationId, session: 41, firstHeight: 105, height: h, peersSeen: junk, guardian: peer(0) },
      (d) => schnorr.sign(d, gnodes[0].secret));
    results.push(halts.takeGuardian(asJson(o)));
  }
  const kept = halts.listGuardian(fid);
  console.log(`statuses ${results.map((r) => r.status).join(',')}; saves ${saves}; bytes written ${written}; kept view of ${kept.length ? (kept[0].observation.length / 2) : 0} bytes`);
  assert.ok(results.every((r) => !r.ok), 'a guardian view of 20,000 made-up peers at heights past the tip is refused');
  assert.equal(kept.length, 0, 'nothing of it is kept or served');
});

test('a guardian\'s honest view (record peers, height within the tip) is still kept; one past the tip with record peers is refused (kanban #4793)', async () => {
  const halts = createHalts({ records, censusSeats: () => [], clocks: { abandonBlocks: 10 }, verify, sign: () => new Uint8Array(64), ownKey: new Uint8Array(32),
    height: async () => 200, ask: async () => 41, load: () => null, save: () => {} });
  await halts.refreshTip();
  const signed = (h) => asJson(signGuardianHaltObservation({ federationId, session: 41, firstHeight: 105, height: h, peersSeen: [peer(1), peer(2)], guardian: peer(0) },
    (d) => schnorr.sign(d, gnodes[0].secret)));
  assert.equal(halts.takeGuardian(signed(0xffffffff)).ok, false, 'past the tip: refused');
  const r = halts.takeGuardian(signed(300));
  assert.equal(r.ok, true, 'within tip + slack, peers from the record: kept');
  assert.equal(halts.listGuardian(fid).length, 1);
});
