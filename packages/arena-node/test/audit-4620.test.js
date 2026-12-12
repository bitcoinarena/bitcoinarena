// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// kanban #4620 (audit wf20 d0-longrun-hosting-1): A SEAT THAT COMES BACK AFTER A FEW DAYS (OR JOINS FRESH) CAN NEVER JUDGE TODAY'S HOSTING ROOT.
//
// A root of day d is judged (hosting-book.js judge) against anchorCensus(d), whose PROBERS are the census at day d's anchor read WITH the
// hosting filter (main.js options.hosting.anchorCensus -> chainCensusKept('hosting-probers', ..., { hosting: true }) -> roster.js
// hostingCensus): that census is governed by the root of day d-1 (candidates d-1, d-2, d-3; a refused one passed over, an unjudged one
// "not yet"). So judging today's root needs yesterday's verdict, which needs the day before's ... back to the first day of protocol 41.
// The chain census rows are kept 3 days (census_kept 'chain:%'), verdicts in memory only, and hosting_bundles are pruned at every seat once
// their day is older than today - HOSTING_KEEP_DAYS - 2. A seat offline for more than 3 days (or a new node) re-derives the chain, finds
// the old bundles served by no seat (pruned everywhere) -> "missing" -> refused -> the anchor census of the next day is read UNFILTERED ->
// its prober draw differs (a node without standing is drawn as a prober again) -> the honest proofs are "signed by a prober not drawn"
// (a peer fault, never cached) -> that root stays "not yet" for good -> every later root and every census of a round of 41 stays
// pending on this seat: it cannot sit any round, while the other seats go on.
//
// Safe behaviour: a fresh seat on day T, fetching bundles from an honest seat that has run since day D0, judges day T-1's root as that
// seat did.
import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { schnorr } from '@noble/curves/secp256k1.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { NETWORK_ID_REGTEST } from '../../arena-protocol/src/genesis-ids.js';
import { signHostingAttest, drawHostingProbers, hostingDayOf, HOSTING_DAY_MS } from '../../arena-protocol/src/hosting-standing.js';
import { createHostingBook } from '../src/hosting-book.js';

const verify = (s, m, k) => { try { return schnorr.verify(s, m, k); } catch { return false; } };
const secretOf = (i) => new Uint8Array(32).fill(i);
const keyOf = (i) => toHex(schnorr.getPublicKey(secretOf(i)));
const signer = (i) => (d) => schnorr.sign(d, secretOf(i));
const NODES = Array.from({ length: 12 }, (_, i) => 0x41 + i);
const ENTRIES = NODES.map((i) => ({ pubkey: schnorr.getPublicKey(secretOf(i)), txid: new Uint8Array(32).fill(i), vout: 0, bondSats: 100000n }));
const NID = toHex(NETWORK_ID_REGTEST);
const BAD = 0x44;   // a node that never passes its test: it has no standing, so it is no prober once a root is in force

// the anchor census of a day as main.js reads it: subjects unfiltered, probers under the root in force (roster.js hostingCensus)
function anchorCensusOf(book, roots) {
  return async (d) => {
    let gov = null;
    for (const dd of [d - 1, d - 2, d - 3]) {
      const r = roots.get(dd); if (!r) continue;
      const v = book().verdict(r);
      if (v && v.refused) continue;
      gov = v; break;
    }
    if (gov && gov.notYet) return { ok: false, notYet: true, why: 'the governing root is not judged yet' };
    const probers = gov && gov.ok ? ENTRIES.filter((e) => gov.standing.has(toHex(e.pubkey))) : ENTRIES;
    return { ok: true, anchor: 1000 + d, subjects: ENTRIES, probers };
  };
}

test('kanban #4620: a seat back after a week judges today\'s hosting root (the bundle chain is not pruned away under it)', async () => {
  const D0 = hostingDayOf(Date.UTC(2026, 11, 1));
  const DAYS = 10;
  let now = 0;
  const roots = new Map(), all = new Map();   // all: every bundle as posted (the control below)
  let A = null;
  A = createHostingBook({ db: new DatabaseSync(':memory:'), networkIdHex: NID, verify, anchorCensus: anchorCensusOf(() => A, roots), nowMs: () => now });
  // THE NETWORK RUNS: each day the drawn probers (from the census under yesterday's root) test every node; the duty node posts the bundle
  for (let d = D0; d < D0 + DAYS; d++) {
    now = (d + 1) * HOSTING_DAY_MS + 3600000;   // the bundle of day d is posted on day d + 1
    const ac = await anchorCensusOf(() => A, roots)(d);
    assert.equal(ac.ok, true, `the honest seat reads day ${d}'s anchor census`);
    const lines = [];
    for (const i of NODES) {
      const s = keyOf(i);
      for (const p of drawHostingProbers({ networkId: NETWORK_ID_REGTEST, day: d, subject: s, entries: ac.probers })) {
        const pi = NODES.find((j) => keyOf(j) === p);
        lines.push(toHex(signHostingAttest({ node: s, day: d, prober: p, passed: i !== BAD, at: d * HOSTING_DAY_MS + 7200000 }, signer(pi))));
      }
    }
    // a day's attests reach the seat in its own day (take keeps today - 4 .. today + 1)
    now = d * HOSTING_DAY_MS + 7200000 + 1000;
    assert.equal(A.takeLines(lines.join('\n')).refused.length, 0);
    now = (d + 1) * HOSTING_DAY_MS + 3600000;
    const own = await A.bundleFor(d);
    assert.equal(own.ok, true, own.why);
    assert.deepEqual(own.bundle.noStanding, [keyOf(BAD)]);
    roots.set(d, own.bundle.root);
    all.set(own.bundle.root, own.bundle);
  }
  const T = D0 + DAYS;   // today
  const last = roots.get(T - 1);
  assert.equal(A.verdict(last).ok, true, 'the seat that ran all along holds today\'s root as standing');

  // A SEAT THAT WAS OFF FOR MORE THAN 3 DAYS (its chain census rows, kept 3 days, are gone) - here: a fresh store - comes back on day T
  now = T * HOSTING_DAY_MS + 2 * 3600000;
  let B = null;
  B = createHostingBook({ db: new DatabaseSync(':memory:'), networkIdHex: NID, verify, anchorCensus: anchorCensusOf(() => B, roots), nowMs: () => now,
    fetchBundle: async (r, judge) => { const b = A.bundleBody(r); if (b && judge) await judge(b); return b; } });
  // it asks again and again for 20 minutes (the census derivation asks verdict() on every read)
  for (let k = 0; k < 40; k++) {
    for (let d = D0; d < T; d++) await B.ensure(roots.get(d));
    now += 31000;
  }
  // CONTROL: the same fresh seat fetching from a store that kept every bundle (nothing pruned) judges the root - the prune is the cause
  let C = null;
  C = createHostingBook({ db: new DatabaseSync(':memory:'), networkIdHex: NID, verify, anchorCensus: anchorCensusOf(() => C, roots), nowMs: () => now,
    fetchBundle: async (r, judge) => { const b = all.get(r) || null; if (b && judge) await judge(b); return b; } });
  for (let d = D0; d < T; d++) await C.ensure(roots.get(d));
  assert.equal(C.verdict(last).ok, true, 'control: with every bundle still served, the fresh seat judges today\'s root');
  assert.notEqual(A.bundleBody(roots.get(D0)), null, 'the honest seat keeps the first day\'s bundle: the chain a fresh seat walks starts there');
  const v = B.verdict(last);
  assert.equal(v.ok, true, `a seat back on day ${T} must judge day ${T - 1}'s honest root as the other seats do; it says: ${JSON.stringify({ notYet: v.notYet, refused: v.refused, why: v.why })}`);
  assert.deepEqual([...v.noStanding], [keyOf(BAD)]);
});
