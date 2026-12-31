// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// KANBAN #7865: the order of rounds for the free slots, when two dishonest peers of six flood every round that closes in the same minute. The seat's own
// scheduler is cut out of server.js and runs with the real takeMissedEntries on a virtual clock; every draw is seeded, so a run repeats.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { takeMissedEntries } from '../src/missed-entries.js';
import { encodeEntryContract, entryId } from '../../arena-protocol/src/contracts.js';
import { encodeHandout, handoutId } from '../../arena-protocol/src/handout.js';
import { toHex } from '../../arena-protocol/src/hash.js';

const b32n = (n) => new Uint8Array(32).fill(n);
const CLOSE = 600000;   // virtual ms: the entry close of every round; the run starts 600 s before it
const MISSED_FROM = CLOSE - 100000;   // from here on the honest peers name the entry this seat missed

const src = readFileSync(new URL('../src/server.js', import.meta.url), 'utf8');
const cut = (a, b) => { const i = src.indexOf(a), j = src.indexOf(b, i); assert.ok(i >= 0 && j >= 0, `server.js has no "${a}" up to "${b}"`); return src.slice(i, j); };
const SCHEDULER = 'const locksPulled = new Map(); let shuttingDown = false;\n' + cut('const roundsPulling = new Map()', '// AND FIRST THE ENTRIES')
  + cut('const pullLocksOf = async', '// each live seat looks') + '\nreturn pullOpenLocks;';

// mulberry32
function seeded(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let x = Math.imul(a ^ (a >>> 15), a | 1);
    x ^= x + Math.imul(x ^ (x >>> 7), x | 61);
    return ((x ^ (x >>> 14)) >>> 0) / 4294967296;
  };
}

// `n` rounds that close together, six peers each. Peers 0 and 1 hand over no entry: they answer it 429, or 404 after 2.8 s ('slow'), and name 4,096
// made-up ids; with 'none' they name the true id and answer 404. The other four hold each round's missed entry.
async function run(n, mode, seed) {
  const random = seeded(seed);
  const bytes = () => Uint8Array.from({ length: 32 }, () => Math.floor(random() * 256));
  let t = 0;
  const q = [], at = (ms, f) => { q.push([t + ms, f]); };
  const sleep = (ms) => new Promise((go) => at(ms, go));
  const rounds = Array.from({ length: n }, () => { const id = bytes(); return { id, k: toHex(id), looks: [], unserved: new Map(), held: false }; });
  const byK = new Map(rounds.map((r) => [r.k, r]));
  const falseIds = Buffer.concat(Array.from({ length: 4096 }, bytes));
  for (const r of rounds) {
    const h = { roundId: r.id, playerPubkey: bytes(), ephemeralPubkey: b32n(1), needed: 1, commitments: [], shares: [] };
    r.handout = encodeHandout(h);
    const c = { roundId: r.id, playerPubkey: bytes(), sessionPubkey: b32n(2), stakeCommitment: b32n(3), stakeMsat: 1000000n, feeMsat: 50000n, donationMsat: 0n,
      joinTick: 0, worldSecret: b32n(0), vssSharesRef: handoutId(h), stakePoint: new Uint8Array(33).fill(2), feePreimage: b32n(5),
      stakeLockOutpoint: { txid: b32n(6), outIdx: 0n }, feeLockOutpoint: { txid: b32n(7), outIdx: 1n }, claimKeyAttestationRef: b32n(8) };
    r.eid = toHex(entryId(c));
    r.entry = encodeEntryContract(c);
  }
  const peers = Array.from({ length: 6 }, (_, i) => `http://p${i}`);
  const inNow = new Set(), errors = [];
  let double = 0;
  const takeMissed = async (rid) => {
    const r = byK.get(toHex(rid));
    if (inNow.has(r.k)) double++;
    inNow.add(r.k);
    r.looks.push(t);
    const fetcher = async (url) => {
      const u = new URL(url), bad = Number(u.hostname.slice(1)) < 2;
      if (u.pathname === '/entry-ids') {
        await sleep(50);
        return new Response(bad && mode !== 'none' ? falseIds : t >= MISSED_FROM ? Buffer.from(r.eid, 'hex') : new Uint8Array(0));
      }
      if (bad) { await sleep(mode === 'slow' ? 2800 : 50); return new Response('no', { status: mode === '429' ? 429 : 404 }); }
      await sleep(50);
      return new Response(u.pathname === '/entry' ? r.entry : r.handout);
    };
    const door = async (path) => { await sleep(20); if (path === '/entry') r.held = true; return 201; };
    try {
      return await takeMissedEntries({ rid, peers, now: () => t, closeMs: BigInt(CLOSE), unserved: r.unserved, fetcher, door, log: () => {},
        held: (e) => r.held && toHex(e) === r.eid, voided: () => false, viewOf: async () => new Set() });
    } finally { inNow.delete(r.k); }
  };
  const pullRoundLocks = async (rid, look) => { look.asked = 6; look.answered = 6; await sleep(300); };
  const round = { now: () => t, openRoundIds: () => (CLOSE > t ? rounds.map((r) => r.id) : []) };
  const env = { round, toHex, takeMissed, pullRoundLocks, verifier: { peersOf: () => peers }, lockRoundCloseMs: () => CLOSE };
  const pull = new Function(...Object.keys(env), SCHEDULER)(...Object.values(env));
  // the shuffle of takeMissedEntries and the seat's own moment of each look draw from Math.random
  const real = Math.random;
  Math.random = random;
  try {
    const tick = () => { pull().catch((e) => errors.push(e)); at(12000 + Math.random() * 6000, tick); };
    at(5000 + Math.random() * 15000, tick);
    while (t < CLOSE) {
      for (let i = 0; i < 3; i++) await new Promise((go) => setImmediate(go));
      t = q.reduce((min, x) => Math.min(min, x[0]), Infinity);
      const due = q.filter((x) => x[0] <= t);
      for (const x of due) q.splice(q.indexOf(x), 1);
      for (const x of due) x[1]();
    }
  } finally { Math.random = real; }
  assert.deepEqual(errors, []);
  const lastMinute = rounds.map((r) => r.looks.filter((x) => CLOSE - x <= 60000).length);
  return { missed: rounds.filter((r) => !r.held).length, noLook: lastMinute.filter((x) => !x).length, most: Math.max(...lastMinute), double };
}

for (const [n, mode] of [[40, '429'], [20, 'slow'], [20, 'none']]) {
  test(`#7865 ${n} rounds close in one minute, two peers of six ${mode === 'none' ? 'hand over nothing' : `flood made-up ids (${mode})`}: each gets its look, no entry is missed`, async () => {
    const got = [];
    for (const seed of [1, 2]) got.push(await run(n, mode, seed));
    console.log(`# ${n} ${mode}: ${JSON.stringify(got)}`);
    for (const g of got) {
      assert.equal(g.missed, 0, 'rounds whose missed entry was not taken');
      assert.equal(g.noLook, 0, 'rounds with no look in the last minute');
      assert.equal(g.double, 0, 'looks at a round that was being looked at');
      if (mode === 'none') assert.ok(g.most <= 2, `${g.most} looks at one round in the last minute`);
    }
  });
}
