// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// kanban #4549 (audit wf20 d0-pat-hosting-2, P1 / P8, a way around the #4510 fix): a stranger's "ARN" 'D' + "ARN" 'H' transaction whose marker names the
// census's own day is still a candidate - and the newest one, so it governs before the honest duty posting's root - when a seat serves a bundle for
// it that stands. Nothing ties the bundle's day (hashed in the root) to the marker's day, and the absence rule ("a node named without standing that
// this seat holds 5 passes of refuses the root") reads only attests this seat still keeps (HOSTING_KEEP_DAYS = 4). So the attacker (one seat, or
// any peer the seat fetches from) takes the honest bundle of a day 5 days back (served by every seat at GET /hosting/standing for 6 days: proofs
// of every node with standing), moves its victims from `proofs` to `noStanding`, hashes the new root and posts it under a marker of TODAY's day.
// Every seat judges it: the anchor of the old day matches, the kept nodes' proofs are genuine drawn passes, and seen(victim) is 0 (those attests
// were pruned). The victims are cut out of every protocol-41 census: never drawn, no fees, no hosting.
// SAFE: a marker whose root is a bundle of another day (or a marker no duty poster wrote) does not govern; the honest root does, victims stay.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { schnorr } from '@noble/curves/secp256k1.js';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';
import { NETWORK_ID_REGTEST } from '../../arena-protocol/src/genesis-ids.js';
import { dutyMarkerOutput } from '../../arena-protocol/src/duty.js';
import { hostingMarkerOutput, hostingRoot, buildHostingBundle, signHostingAttest, HOSTING_VERSION } from '../../arena-protocol/src/hosting-standing.js';
import { createHostingBook } from '../src/hosting-book.js';
import { hostingCensus } from '../src/roster.js';

const verify = (s, m, k) => { try { return schnorr.verify(s, m, k); } catch { return false; } };
const NID = toHex(NETWORK_ID_REGTEST);
const DAY = 20600;            // the honest root's day; the census is of DAY + 1
const OLD = DAY - 4;          // a day whose attests a seat no longer keeps on DAY + 1
const DAYMS = 86400000;

function rawTx(outs) {
  const raw = []; const u32 = (n) => raw.push(n & 255, (n >>> 8) & 255, (n >>> 16) & 255, (n >>> 24) & 255);
  u32(2); raw.push(1, ...createHash('sha256').update(randomBytes(8)).digest()); u32(0); raw.push(0); u32(0xffffffff);
  raw.push(outs.length);
  for (const o of outs) raw.push(...new Array(8).fill(0), o.script.length, ...o.script);
  u32(0);
  return Uint8Array.from(raw);
}

test('wf20-d0-pat-hosting-2: a stranger marker of the census day over a re-cut old bundle cuts honest nodes out of the 41 census', async () => {
  // seven bonded nodes; every node's drawn probers are the six others (fewer than HOSTING_PROBERS)
  const nodes = Array.from({ length: 7 }, (_, i) => { const sk = new Uint8Array(32).fill(i + 1); return { sk, pk: toHex(schnorr.getPublicKey(sk)) }; });
  const entries = nodes.map((n, i) => ({ pubkey: fromHex(n.pk), txid: new Uint8Array(32).fill(0x40 + i), vout: 0, bondSats: 100000n, advertId: new Uint8Array(32).fill(0x60 + i), height: 50, roles: [], hostedGames: [] }));
  const anchorCensus = async () => ({ ok: true, anchor: 90, subjects: entries, probers: entries });
  let now = OLD * DAYMS + 3600000;
  const db = new DatabaseSync(':memory:');
  const fetched = new Map();
  const book = createHostingBook({ db, networkIdHex: NID, verify, nowMs: () => now, anchorCensus, fetchBundle: async (root) => fetched.get(root) || null });

  // DAY OLD: every node passes its tests; the seat holds the attests; the honest bundle of OLD (all seven with standing) stands
  const attestsOf = (day) => {
    const lines = [];
    for (const s of nodes) for (const p of nodes) if (p !== s) lines.push(toHex(signHostingAttest({ node: s.pk, day, prober: p.pk, passed: true, at: day * DAYMS + 7200000 }, (d) => schnorr.sign(d, p.sk))));
    return lines.join('\n');
  };
  book.takeLines(attestsOf(OLD));
  for (let i = 0; i < 3; i++) await new Promise((r) => setImmediate(r));
  const oldBundle = (await book.bundleFor(OLD)).bundle;
  assert.ok(oldBundle && oldBundle.noStanding.length === 0, 'the honest bundle of the old day stands, every node with standing');

  // DAY: the same; the honest duty posting of DAY + 1 commits DAY's root (every node with standing)
  now = DAY * DAYMS + 3600000;
  book.takeLines(attestsOf(DAY));
  const honestBundle = (await book.bundleFor(DAY)).bundle;
  const honest = honestBundle.root;

  // the attacker re-cuts the OLD bundle: victims (two nodes) moved to noStanding; the other five keep their genuine OLD proofs
  const victims = [nodes[1].pk, nodes[2].pk].sort();
  const proofs = { ...oldBundle.proofs }; for (const v of victims) delete proofs[v];
  const forgedBundle = { day: OLD, anchor: oldBundle.anchor, noStanding: victims, proofs };
  const forged = toHex(hostingRoot({ day: OLD, anchor: oldBundle.anchor, noStanding: victims }));
  fetched.set(forged, forgedBundle);

  // DAY + 1: the census of a 41 round; the stranger's marker names DAY + 1 (a candidate, the newest) and carries any duty marker
  now = (DAY + 1) * DAYMS + 3600000;
  book.takeLines(attestsOf(DAY + 1).split('\n')[0]);          // the seat keeps working (its hourly prune drops days before DAY + 1 - 4)
  const header = (i) => { const h = new Uint8Array(80); new DataView(h.buffer).setUint32(68, (DAY + 1) * 86400 + 3600 + i * 60, true); return h; };
  const view = { firstHeight: 92, blocks: [
    ...Array.from({ length: 8 }, () => ({ transactions: [] })),
    { transactions: [rawTx([hostingMarkerOutput(DAY, honest), dutyMarkerOutput(DAY, 'rps-day')])] },              // 100: the honest duty posting
    { transactions: [rawTx([hostingMarkerOutput(DAY + 1, forged), dutyMarkerOutput(DAY + 1, 'nothing')])] },      // 101: the stranger
    { transactions: [] },
  ].map((b, i) => ({ ...b, header: header(i) })) };
  const census = { ok: true, entries, leaves: [], root: new Uint8Array(32) };
  const contract = { protocolVersion: HOSTING_VERSION, censusHeight: 102, censusConfirmations: 1 };
  const hosting = { verdict: book.verdict, dayMs: DAYMS };
  hostingCensus(census, view, contract, hosting);
  await book.ensure(forged);
  const c = hostingCensus(census, view, contract, hosting);
  const kept = (c.entries || []).map((e) => toHex(e.pubkey));
  console.log(`seen(victim) on day ${OLD}: ${book.seenPasses(victims[0], OLD, nodes.map((n) => n.pk))}; verdict on the forged root: ${JSON.stringify(book.verdict(forged).ok)}`);
  console.log(`census of a 41 round: ok=${c.ok} governed by ${c.hosting && c.hosting.root.slice(0, 16)} (honest ${honest.slice(0, 16)}, forged ${forged.slice(0, 16)}); without ${JSON.stringify(c.hosting && c.hosting.without && c.hosting.without.map((k) => k.slice(0, 8)))}`);
  assert.equal(c.ok, true, c.why);
  assert.equal(c.hosting && c.hosting.root, honest, 'a stranger\'s marker over a bundle of another day must not govern the census');
  for (const v of victims) assert.ok(kept.includes(v), `honest node ${v.slice(0, 16)} (standing on DAY) must stay in the census`);
});
