// Audit settle a9-1-1 (gap in #2737 / #3038 / #3569, the rebuild-per-request class, on the FROST doors): POST /settle-commit,
// /settle-share and /settle-signature are public and unsigned asks are taken. Each builds the settlement bytes first
// (settlement.js commit/share/take -> fedMessage / message). fedMessage keys its kept build by `round:fed:<federation>`, and the
// federation is the asker's query parameter (any 64-hex): a made-up federation id misses the cache on every request, runs planOf -
// the whole plan from the store (entries on record, the finality of every run, stake and fee locks, gifts, each federation's fee
// rule, the split) - and is refused ("settles in its one federation" / "moves nothing in federation ...") with nothing kept. The
// same for message(): a round whose plan refuses (nobody lost a lock, a loser's P not yet open, ...) keeps no miss, so every
// /settle-commit?round=<id> rebuilds it. #2737 / #3038 / #3569 gave the public GET readers a kept summary and a kept miss; the
// commit, share and signature doors have neither.
// SAFE: a stranger's repeated asks with made-up federation ids (or for a round whose plan refuses) do not rebuild the round's whole
// plan from the store on every request.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';

import { LockSettlement } from '../src/settlement.js';
import * as curve from '../src/curve.js';

const RID = new Uint8Array(32).fill(0x6b);

function seat(planOf) {
  const round = { get: () => null, lockSettlement: () => null, fedLockSettlementsOf: () => [] };
  const s = new LockSettlement(round, { curve, random: () => new Uint8Array(32), dkg: {}, port: { settle: async () => ({}) } });
  let rebuilt = 0;
  s.planOf = async (...a) => { rebuilt++; return planOf(...a); };
  return { s, rebuilt: () => rebuilt };
}

test('POST /settle-commit with made-up federation ids does not rebuild the round\'s whole plan per request', async () => {
  // a one-federation round settled here: its plan builds (ok), but it has no per-federation settlement
  const { s, rebuilt } = seat(async () => ({ ok: true, anyFed: false, plan: { payouts: [], claims: [] } }));
  const N = 50;
  for (let i = 0; i < N; i++) {
    const got = await s.commit(RID, { federation: randomBytes(32).toString('hex') });   // POST /settle-commit?round=<id>&federation=<junk>
    assert.equal(got.ok, false);
  }
  // and the share and signature doors (POST /settle-share, /settle-signature with &federation=<junk>) build the same way
  for (let i = 0; i < N; i++) await s.take(RID, new Uint8Array(64), { federation: randomBytes(32).toString('hex') });
  console.log(`# ${2 * N} unsigned asks with made-up federation ids: ${rebuilt()} whole-plan rebuilds`);
  assert.ok(rebuilt() <= 2, `${2 * N} stranger asks with made-up federation ids rebuilt the round's whole plan ${rebuilt()} times`);
});

test('POST /settle-commit for a round whose plan refuses does not rebuild it per request', async () => {
  const { s, rebuilt } = seat(async () => ({ ok: false, status: 409, why: 'no lock is claimed: no loser\'s lock is claimed in this round' }));
  const N = 50;
  for (let i = 0; i < N; i++) { const got = await s.commit(RID, {}); assert.equal(got.ok, false); }
  console.log(`# ${N} unsigned asks for a round whose plan refuses: ${rebuilt()} whole-plan rebuilds`);
  assert.ok(rebuilt() <= 2, `${N} stranger asks for one round rebuilt its whole plan ${rebuilt()} times`);
});
