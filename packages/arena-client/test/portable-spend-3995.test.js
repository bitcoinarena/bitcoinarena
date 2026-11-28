// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// KANBAN #3995 (#3930 step 3, spec §24C.1 tests: "two devices at once spend a note once"): one wallet, signed in by name + PIN at two
// origins (the login page at its main place and an IPFS copy, or two devices). Neither origin sees the other's storage, so opening the wallet
// again from storage after an "already spent" refusal (kanban #3237) finds the same stale notes. The federation spends each note once; the
// origin that lost is recovered from the federation and spends once more from what is left - nothing is paid twice, nothing is lost.
// The fake lock client: notes read from its store at join, spent from memory and removed through the store; `recover` fills an EMPTY store
// with the federation's unspent notes of the secret (as mintv2 recovery does) and opens it; a kept store opens as join.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openPlayerWallet, walletStoreFor, walletSecretFor, setElsewhereSettleMs, ELSEWHERE_TRIES } from '../src/page-lock.js';

setElsewhereSettleMs(5);
import { TEST_FEDERATION_ID } from '../../arena-protocol/src/test-federation.js';

const INVITE = 'fed11qgqzc2nhwden5te0vejkg6tdd9h8gepwvejkg6tdd9h8garhduhx6at5d9h8jmn9wshxxmmd9uqqzgxg6s3evnr6m9zdxr6hxkdkukexpcs3mn7mj3g5pc5dfh63l4tj6g9zk4er';
const storage = () => { const m = new Map(); return { m, getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k),
  key: (i) => [...m.keys()][i] ?? null, get length() { return m.size; } }; };
const seed = new Uint8Array(32).fill(0x39);

function federation(issued) {
  const spent = new Set(), log = [];
  let recovers = 0, made = 0;
  const open = (store, how) => {
    const notes = new Map(JSON.parse(store.entries()).filter(([k]) => k.startsWith('aa')));
    return {
      how,
      balanceMsat: async () => String([...notes.values()].reduce((s, v) => s + parseInt(v, 16), 0)),
      issuingDetail: async () => '[]',
      // one note in, the change out as a new note of this secret (issued: the federation's record of it - what recovery finds)
      sendEcash: async (msat) => {
        const [k, v] = [...notes].find(([, x]) => parseInt(x, 16) >= Number(msat)) || [];
        if (!k) throw new Error('insufficient funds');
        notes.delete(k); store.remove(k);
        await null;
        if (spent.has(k)) { log.push(`refused ${k}`); throw new Error('invalid input: 2-The note is already spent'); }
        spent.add(k); log.push(`spent ${k}`);
        const change = parseInt(v, 16) - Number(msat);
        if (change > 0) { const c = `aa${String(++made).padStart(2, '0')}c`; issued.push([c, change.toString(16)]); notes.set(c, change.toString(16)); store.put(c, change.toString(16)); }
        return JSON.stringify({ note: k });
      },
    };
  };
  const LockClient = () => ({
    join: async (_i, _f, _s, store) => open(store, 'join'),
    recover: async (_i, _f, _s, store) => {
      if (JSON.parse(store.entries()).length) return open(store, 'join');   // a kept store opens as join (lock-client recover)
      recovers += 1;
      for (const [k, v] of issued) if (!spent.has(k)) store.put(k, v);
      return open(store, 'recover');
    },
  });
  return { LockClient, spent, log, recovers: () => recovers };
}

function origin(issued) {
  const S = storage();
  const st = walletStoreFor(S, TEST_FEDERATION_ID, walletSecretFor(seed, TEST_FEDERATION_ID));
  st.entries();
  for (const [k, v] of issued) st.put(k, v);
  return S;
}

test('#3995 the same wallet at two origins spends at once: the note is spent once, the losing origin recovers the other\'s change and spends from it', async () => {
  const issued = [['aa01', '3e8']];   // one note of 1000 msat; both origins hold it
  const F = federation(issued);
  const A = origin(issued), B = origin(issued);
  const open = (S) => openPlayerWallet({ federationId: TEST_FEDERATION_ID, invite: INVITE, seed, LockClient: F.LockClient(), storage: S });
  const [wa, wb] = await Promise.all([open(A), open(B)]);
  const [ra, rb] = await Promise.all([wa.sendEcash('300'), wb.sendEcash('300')]);
  const got = [JSON.parse(ra).note, JSON.parse(rb).note];
  console.log(`  MEASURED #3995: origin A spent ${got[0]}, origin B spent ${got[1]}; federation log ${F.log.join(', ')}; recoveries ${F.recovers()}`);
  assert.equal(got[0], 'aa01');
  assert.equal(got[1], 'aa01c', 'origin B spent the change origin A was issued - found by recovery, never in B\'s storage');
  assert.equal(F.log.filter((l) => l.startsWith('spent')).length, 2, 'two spends paid');
  assert.deepEqual(F.log.filter((l) => l.startsWith('refused')), ['refused aa01'], 'the one double spend refused by the federation, nothing paid for it');
  assert.equal(F.recovers(), 1, 'the origin that lost recovered once');
  assert.equal(await wb.balanceMsat(), '400', 'origin B reads 1000 - 300 - 300');
  // the stale copy is kept beside the recovered wallet, never dropped
  const stale = [...B.m.keys()].find((k) => k.startsWith('arena.walletstale.'));
  assert.ok(stale, 'origin B keeps the stale copy');
});

test('#3995 after the other origin spent everything: the spend is refused by name (insufficient funds), never paid twice', async () => {
  const issued = [['aa01', '64']];
  const F = federation(issued);
  const B = origin(issued);
  const wb = await openPlayerWallet({ federationId: TEST_FEDERATION_ID, invite: INVITE, seed, LockClient: F.LockClient(), storage: B });
  F.spent.add('aa01');   // origin A spent the one note
  await assert.rejects(wb.sendEcash('100'), /insufficient funds/);
  assert.equal(F.recovers(), 1, 'recovered once, then opened again from the recovered store');
  void ELSEWHERE_TRIES;
  assert.equal(await wb.balanceMsat(), '0');
});

test('#3995 a stale wallet is not emptied while money is still being issued to it', async () => {
  const issued = [['aa01', '64'], ['aa02', '64']];
  const F = federation(issued);
  const B = origin(issued);
  const base = F.LockClient();
  const LockClient = { ...base, join: async (...a) => { const c = await base.join(...a); c.issuingDetail = async () => JSON.stringify([{ txid: 'ab', msat: 1000, accepted: false }]); return c; } };
  const wb = await openPlayerWallet({ federationId: TEST_FEDERATION_ID, invite: INVITE, seed, LockClient, storage: B });
  F.spent.add('aa01'); F.spent.add('aa02');
  await assert.rejects(wb.sendEcash('100'), /money is still arriving here/);
  assert.equal(F.recovers(), 0);
});

test('#3995 the recovered notes land in the store after the recovering client answered: opened again from it, then spent', async () => {
  const issued = [['aa01', '3e8']];
  const F = federation(issued);
  const B = origin(issued);
  const wb = await openPlayerWallet({ federationId: TEST_FEDERATION_ID, invite: INVITE, seed, LockClient: F.LockClient(), storage: B });
  F.spent.add('aa01');   // origin A spent it; its change of 700 msat is issued only after B's first recovery
  // the recovery's notes land in the store after the recovering client was handed back (as measured): 700 msat, 1 ms later
  const st = walletStoreFor(B, TEST_FEDERATION_ID, walletSecretFor(seed, TEST_FEDERATION_ID));
  const late = setTimeout(() => { st.entries(); st.put('aa77c', '2bc'); }, 1);
  const r = JSON.parse(await wb.sendEcash('300'));
  clearTimeout(late);
  assert.equal(r.note, 'aa77c');
  assert.equal(F.recovers(), 1);
  assert.equal(await wb.balanceMsat(), '400');
});
