// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #5530: a seat's first seating tick read every certificate it ever kept, twice, before it seated anything: once for a write-in that a crash
// cut (kanban #1940), once for a missing reseat row (kanban #4784). It now reads the certificates still owed one of the two (seat_owed). Each case
// here leaves one certificate without its write-in in another way; the next start must write it in, and only it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import { openStore } from '../src/store.js';
import { INDEX_PAGE, seatingAgent } from '../src/seating-agent.js';
import { usedMarkerTables } from '../src/transcript-prune.js';
import { encodeRoundContract, decodeRoundContract, roundId as roundIdOf } from '../../arena-protocol/src/contracts.js';
import { encodeSeatingCertificate, seatingId } from '../../arena-protocol/src/seating.js';
import { TEST_FEDERATION_ID } from '../../arena-protocol/src/test-federation.js';
import { TEST_DONATION_SET_REGTEST } from '../../arena-protocol/src/test-donation-sets.js';
import { donationSetId } from '../../arena-protocol/src/donation.js';
import { NETWORK_ID_REGTEST } from '../../arena-protocol/src/genesis-ids.js';
import { LEGACY_GAME_FACTS } from '../../arena-protocol/src/legacy-game-facts.js';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';

const b32 = (n) => new Uint8Array(32).fill(n);
const NODES = Array.from({ length: 9 }, (_, i) => schnorr.getPublicKey(b32(i + 1)));
const FIRST = [0, 1, 2, 3, 4, 5, 6], A = [0, 1, 2, 3, 4, 5, 8], B = [0, 1, 2, 3, 4, 6, 7];
const DAY = 86400000, START = 1_766_620_800_000, NOW = START - 100_000;
const TABLE_GAME = fromHex(Object.keys(LEGACY_GAME_FACTS).find((id) => LEGACY_GAME_FACTS[id].seatsPerTable));   // a game seated per table
const keysOf = (idx) => idx.map((i) => NODES[i]);
const contractOf = (n, extra = {}) => encodeRoundContract({
  networkId: NETWORK_ID_REGTEST, configHash: b32(0x31), censusConfirmations: 6, gameVerifySlots: 7, settlementSlots: 7, gameId: b32(0x32), simCoreHash: b32(0x33),
  startTimeMs: BigInt(START + n), entryCloseMs: BigInt(START + n - 58500), objectionWindowMs: 600000n, custody: 'FEDERATION', slashMinimumServed: 20, slashRemainder: 'SPLIT',
  federationId: TEST_FEDERATION_ID, stakeExpiryBlocks: 144, publicationRelays: ['wss://r.example'], donationSetId: donationSetId(TEST_DONATION_SET_REGTEST.recipients),
  censusHeight: 900000, censusRoot: b32(2), committeeTimeMs: BigInt(START + n - 60000), randomnessRule: 'bitcoin-block-hash',
  stakeMsat: 0n, bondMinSats: 50000n, blockTicks: 9000, exposureReference: 1000, corridorHalfWidth: 40, spawnFreeRadius: 20,
  timeFloor: 30, timeCeil: 150, minScore: 1, rankNumerator: 3, rankDenominator: 4, protocolVersion: 2, nodes: [], ...extra,
});
const certOf = (rid, idx, role = 'settlement') => encodeSeatingCertificate({ roundId: rid, role, seated: keysOf(idx), signatures: keysOf(idx).map((k) => ({ nodePubkey: k, signature: new Uint8Array(64) })) });

/** A seat's store and its starts: `start()` is the seating agent made anew on it, as after a restart. */
function seat() {
  const db = openStore(':memory:');
  const signerNodes = (rid) => db.prepare('SELECT pubkey FROM signer_nodes WHERE round_id = ? ORDER BY pubkey').all(rid).map((r) => new Uint8Array(r.pubkey));
  const writeNodes = (rid, keys) => { db.prepare('DELETE FROM signer_nodes WHERE round_id = ?').run(rid); for (const k of keys) db.prepare('INSERT INTO signer_nodes (round_id, pubkey) VALUES (?, ?)').run(rid, k); };
  const s = {
    db, applied: [], logged: [], certRows: 0, now: NOW,
    // no such table before kanban #5530: nothing is owed there
    owed: () => (!db.prepare("SELECT 1 FROM sqlite_master WHERE name = 'seat_owed'").get() ? [] : db.prepare('SELECT cert_of, role FROM seat_owed ORDER BY cert_of, role').all()).map((r) => `${toHex(new Uint8Array(r.cert_of))}:${r.role}`),
    seatedIn: (rid) => signerNodes(rid).map(toHex).sort().join() === keysOf(A).map(toHex).sort().join(),
    /** A round held, its signer nodes the draw's first 7. */
    round: (n, extra) => {
      const bytes = contractOf(n, extra), rid = roundIdOf(decodeRoundContract(bytes));
      db.prepare('INSERT INTO rounds (round_id, contract, state, opened_ms) VALUES (?, ?, 0, 1)').run(rid, bytes);
      writeNodes(rid, keysOf(FIRST));
      return rid;
    },
    /** The certificate's own write and nothing after it: a seat killed there, or a version from before seat_owed. */
    keepOnly: (rid, idx = A, role = 'settlement') => db.prepare('INSERT OR IGNORE INTO seat_certs (round_id, role, cert, confirmed) VALUES (?, ?, ?, 1)').run(rid, role, certOf(rid, idx, role)),
    start: ({ onSeated = (rid, role, seated) => { if (role === 'settlement') writeNodes(rid, seated); } } = {}) => {
      // the rows of seat_certs the agent's statements answer
      const counted = { exec: (q) => db.exec(q), get isTransaction() { return db.isTransaction; }, prepare: (q) => {
        const st = db.prepare(q);
        if (!/^\s*SELECT\b.*\bseat_certs\b/is.test(q)) return st;
        return { all: (...a) => { const r = st.all(...a); s.certRows += r.length; return r; }, get: (...a) => { const r = st.get(...a); if (r) s.certRows += 1; return r; } };
      } };
      return seatingAgent({ round: { db: counted, pubkey: NODES[0], signerNodes, get: (id) => db.prepare('SELECT contract FROM rounds WHERE round_id = ?').get(id) },
        roster: { committeeFor: () => ({ ok: true, drawn: NODES.map((pubkey) => ({ pubkey, advert: {} })) }) }, sign: () => new Uint8Array(64), verify: () => true,
        fetcher: async () => new Response('{}'), nowMs: () => s.now, log: (m) => s.logged.push(m),
        onSeated: (rid, role, seated, ...more) => { if (role === 'settlement') s.applied.push(toHex(rid)); return onSeated(rid, role, seated, ...more); } });
    },
    /** One start and its first tick: what it wrote in, and how many rows of seat_certs it read. */
    restart: async (opts) => { const agent = s.start(opts); s.applied.length = 0; s.certRows = 0; await agent.tick(); await agent.settled(); return { applied: [...s.applied], certRows: s.certRows }; },
  };
  return s;
}
/** A seat that ran before: `n` rounds long over, certified and written in, the first start's look at them done. */
async function ranBefore(n = 3) {
  const s = seat();
  s.start();
  const rids = Array.from({ length: n }, (_, i) => s.round(i - 40 * DAY));
  for (const rid of rids) s.keepOnly(rid);
  await s.restart();
  assert.deepEqual({ owed: s.owed(), in: rids.every(s.seatedIn) }, { owed: [], in: true }, 'every certificate written in, none owed');
  return { s, rids };
}
const writtenInAtNextStart = async (s, rid) => {
  assert.equal(s.seatedIn(rid), false, 'the write-in is missing before the start');
  const { applied } = await s.restart();
  assert.deepEqual({ applied, in: s.seatedIn(rid), owed: s.owed() }, { applied: [toHex(rid)], in: true, owed: [] });
};

test('#5530 a second start reads no certificate that is written in, and still writes in the one that is not', async () => {
  const { s } = await ranBefore(300);
  assert.deepEqual(await s.restart(), { applied: [], certRows: 0 });
  const rid = s.round(-20 * DAY);
  s.keepOnly(rid);
  const { applied, certRows } = await s.restart();
  assert.deepEqual({ applied, few: certRows > 0 && certRows <= 4 }, { applied: [toHex(rid)], few: true }, `${certRows} rows of seat_certs read for one certificate owed`);
});

test('#5530 a certificate this seat keeps and writes in is owed nothing', async () => {
  const s = seat(), agent = s.start(), rid = s.round(1);
  for (const role of ['game', 'settlement']) assert.equal(agent.keepCert(rid, role, certOf(rid, A, role)).kept, true);
  assert.deepEqual({ in: s.seatedIn(rid), owed: s.owed() }, { in: true, owed: [] });
});

test('#5530 a crash between a certificate and its write-in', async () => {
  const { s } = await ranBefore();
  const rid = s.round(10);
  const agent = s.start({ onSeated: () => { throw new Error('killed'); } });
  assert.equal(agent.keepCert(rid, 'settlement', certOf(rid, A)).kept, true);
  assert.deepEqual(s.owed(), [`${toHex(rid)}:settlement`]);
  await writtenInAtNextStart(s, rid);
});

test('#5530 a crash between a write-in and the end of its row: nothing is written twice, and the row goes', async () => {
  const { s } = await ranBefore();
  const rid = s.round(10);
  const agent = s.start();
  s.db.exec("CREATE TRIGGER killed BEFORE DELETE ON seat_owed BEGIN SELECT RAISE(ABORT, 'killed'); END");
  assert.equal(agent.keepCert(rid, 'settlement', certOf(rid, A)).kept, true);
  s.db.exec('DROP TRIGGER killed');
  assert.deepEqual({ in: s.seatedIn(rid), owed: s.owed() }, { in: true, owed: [`${toHex(rid)}:settlement`] });
  assert.deepEqual({ applied: (await s.restart()).applied, owed: s.owed() }, { applied: [], owed: [] });
});

test('#5530 a write-in that throws at a start is tried again at the next', async () => {
  const { s } = await ranBefore();
  const rid = s.round(10);
  s.keepOnly(rid);
  await s.restart({ onSeated: () => { throw new Error('busy'); } });
  assert.ok(s.logged.some((m) => /write-in again: busy/.test(m)), 'the first start tried');
  await writtenInAtNextStart(s, rid);
});

test('#5530 a write-in that changes nothing (a table\'s writer not there yet), when kept and at a start, stays owed', async () => {
  const { s } = await ranBefore();
  const rid = s.round(10), nothing = { onSeated: () => {} };
  assert.equal(s.start(nothing).keepCert(rid, 'settlement', certOf(rid, A)).kept, true);
  assert.deepEqual({ applied: (await s.restart(nothing)).applied, owed: s.owed() }, { applied: [toHex(rid)], owed: [`${toHex(rid)}:settlement`] });
  await writtenInAtNextStart(s, rid);
});

test('#5530 a certificate replaced in place, killed before the new one is written in', async () => {
  const s = seat(), rid = s.round(1);
  const idOf = (idx) => toHex(seatingId({ roundId: rid, role: 'settlement', seated: keysOf(idx) }));
  const [lower, higher] = idOf(A) < idOf(B) ? [A, B] : [B, A];
  const seats = (idx) => ({ kept: s.db.prepare('SELECT pubkey FROM signer_nodes WHERE round_id = ? ORDER BY pubkey').all(rid).map((r) => toHex(new Uint8Array(r.pubkey))).join() === keysOf(idx).map(toHex).sort().join(), owed: s.owed().length });
  assert.equal(s.start().keepCert(rid, 'settlement', certOf(rid, higher)).kept, true);
  assert.deepEqual(seats(higher), { kept: true, owed: 0 });
  const rowid = () => s.db.prepare('SELECT rowid AS n FROM seat_certs WHERE round_id = ?').get(rid).n, was = rowid();
  const agent = s.start({ onSeated: () => { throw new Error('killed'); } });
  assert.equal(agent.keepCert(rid, 'settlement', certOf(rid, lower)).stands, idOf(lower), 'the lower list hash takes the place of the one held');
  assert.equal(rowid(), was, 'in the same row');
  assert.deepEqual(seats(higher), { kept: true, owed: 1 });
  await s.restart();
  assert.deepEqual(seats(lower), { kept: true, owed: 0 });
});

test('#5530 an equivocated certificate that stands again is written in at the next start', async () => {
  const s = seat(), rid = s.round(1);
  const idOf = (idx) => toHex(seatingId({ roundId: rid, role: 'settlement', seated: keysOf(idx) }));
  const [lower, higher] = idOf(A) < idOf(B) ? [A, B] : [B, A];
  s.start();
  s.keepOnly(rid, lower);
  // the pair as kept before the lower list hash stood (kanban #4891): it seats nothing, and its round went back to the draw
  s.db.prepare('INSERT INTO seat_equivocations (round_id, role, a, b) VALUES (?, ?, ?, ?)').run(rid, 'settlement', certOf(rid, lower), certOf(rid, higher));
  s.db.exec('DELETE FROM seat_owed');
  const agent = s.start();
  assert.equal(agent.seatedFor(rid, 'settlement'), null);
  assert.equal(agent.keepCert(rid, 'settlement', certOf(rid, higher)).stands, idOf(lower));
  assert.deepEqual({ applied: (await s.restart()).applied, owed: s.owed() }, { applied: [toHex(rid)], owed: [] });
});

test('#5530 a certificate of a round long over that arrives late, and a clock that went back', async () => {
  const { s } = await ranBefore();
  const rid = s.round(-30 * DAY);
  s.keepOnly(rid);
  s.now = NOW - 365 * DAY;
  await writtenInAtNextStart(s, rid);
});

test('#5530 a certificate kept before its round: owed until the round is held', async () => {
  const { s } = await ranBefore();
  const bytes = contractOf(10), rid = roundIdOf(decodeRoundContract(bytes));
  s.keepOnly(rid);
  assert.deepEqual({ applied: (await s.restart()).applied, owed: s.owed() }, { applied: [], owed: [`${toHex(rid)}:settlement`] });
  assert.equal(toHex(s.round(10)), toHex(rid));
  await writtenInAtNextStart(s, rid);
});

test('#5530 a table check-in\'s game certificate kept before its round gets its reseat row once the round is held', async () => {
  const { s } = await ranBefore();
  const table = { gameId: TABLE_GAME, seriesId: b32(0x77), roundIndex: 5 }, rid = roundIdOf(decodeRoundContract(contractOf(10, table)));
  s.keepOnly(rid, A, 'game');
  await s.restart();
  assert.deepEqual(s.owed(), [`${toHex(rid)}:game`]);
  s.round(10, table);
  await s.restart();
  assert.deepEqual({ rows: s.db.prepare('SELECT role, idx FROM seat_reseats').all().map((r) => `${r.role} ${r.idx}`), owed: s.owed() }, { rows: ['game 5'], owed: [] });
});

test('#5530 a table check-in\'s settlement certificate kept with its reseat row before its round: owed until the round is held', async () => {
  const { s } = await ranBefore();
  const table = { gameId: TABLE_GAME, seriesId: b32(0x77), roundIndex: 5 }, rid = roundIdOf(decodeRoundContract(contractOf(10, table)));
  s.keepOnly(rid);
  s.db.prepare('INSERT INTO seat_reseats (round_id, role, anchor, idx) VALUES (?, ?, ?, ?)').run(rid, 'settlement', 'aa'.repeat(32), 5);
  assert.deepEqual({ applied: (await s.restart()).applied, owed: s.owed() }, { applied: [], owed: [`${toHex(rid)}:settlement`] });
  s.round(10, table);
  await writtenInAtNextStart(s, rid);
});

test('#5530 a round pruned while its certificate was owed: its row goes, and no row ever counts as a use of its round', async () => {
  const { s } = await ranBefore();
  const rid = s.round(10);
  s.keepOnly(rid);
  assert.equal(usedMarkerTables(s.db).includes('seat_owed'), false);
  for (const t of ['rounds', 'signer_nodes', 'seat_certs']) s.db.prepare(`DELETE FROM ${t} WHERE round_id = ?`).run(rid);
  assert.deepEqual({ applied: (await s.restart()).applied, owed: s.owed() }, { applied: [], owed: [] });
});

test('#5530 rows deleted, the store vacuumed, then a certificate cut from its write-in', async () => {
  const { s, rids } = await ranBefore();
  s.db.prepare('DELETE FROM seat_certs WHERE round_id = ?').run(rids[0]);
  const rid = s.round(10);
  s.keepOnly(rid);
  s.db.exec('VACUUM');
  await writtenInAtNextStart(s, rid);
});

test('#5530 a store from before seat_owed: its first start looks at every certificate once', async () => {
  const { s } = await ranBefore();
  s.db.exec('DROP TRIGGER seat_owed_kept; DROP TRIGGER seat_owed_replaced; DROP TABLE seat_owed');
  const rid = s.round(-20 * DAY);
  s.keepOnly(rid);
  await writtenInAtNextStart(s, rid);
  assert.deepEqual(await s.restart(), { applied: [], certRows: 0 });
});

for (const gone of ['seat_owed_kept', 'seat_owed_replaced']) test(`#5530 a store that lost its trigger ${gone}: what was kept or replaced meanwhile is written in at the next start, and the trigger is back`, async () => {
  const { s, rids } = await ranBefore();
  s.db.exec(`DROP TRIGGER ${gone}`);
  const rid = gone === 'seat_owed_kept' ? s.round(-20 * DAY) : rids[0];
  if (gone === 'seat_owed_kept') s.keepOnly(rid);
  else s.db.prepare('UPDATE seat_certs SET cert = ? WHERE round_id = ? AND role = ?').run(certOf(rid, B), rid, 'settlement');
  assert.deepEqual(s.owed(), []);
  const { applied } = await s.restart();
  assert.deepEqual({ applied, owed: s.owed(), back: s.db.prepare('SELECT COUNT(*) AS n FROM sqlite_master WHERE name = ?').get(gone).n }, { applied: [toHex(rid)], owed: [], back: 1 });
  assert.deepEqual(await s.restart(), { applied: [], certRows: 0 });
});

test('#5530 an older version ran on the store for a while: what it kept or replaced is owed when the newer one is back', async () => {
  const { s, rids } = await ranBefore();
  const rid = s.round(10);
  s.keepOnly(rid, B);                                   // the older version's own two statements, no seat_owed in them
  s.db.prepare('UPDATE seat_certs SET cert = ? WHERE round_id = ? AND role = ?').run(certOf(rid, A), rid, 'settlement');
  s.db.prepare('UPDATE seat_certs SET cert = ? WHERE round_id = ? AND role = ?').run(certOf(rids[1], B), rids[1], 'settlement');
  const { applied } = await s.restart();
  assert.deepEqual({ applied: applied.sort(), in: s.seatedIn(rid), owed: s.owed() }, { applied: [toHex(rid), toHex(rids[1])].sort(), in: true, owed: [] });
});

test('#5530 a missing reseat row that cannot be written stays owed and is written at the next start; the other certificates are settled', async () => {
  const { s } = await ranBefore();
  const checkIn = s.round(10, { gameId: TABLE_GAME, seriesId: b32(0x77), roundIndex: 5 }), others = [11, 12, 13].map((n) => s.round(n));
  for (const rid of [checkIn, ...others]) s.keepOnly(rid);
  s.db.exec("CREATE TRIGGER full BEFORE INSERT ON seat_reseats BEGIN SELECT RAISE(ABORT, 'disk full'); END");
  const agent = s.start();
  await agent.tick(); await agent.settled();
  assert.deepEqual({ ready: await agent.reseatsReady(), owed: s.owed() }, { ready: false, owed: [`${toHex(checkIn)}:settlement`] });
  s.db.exec('DROP TRIGGER full');
  const next = s.start();
  await next.tick(); await next.settled();
  assert.deepEqual({ ready: await next.reseatsReady(), rows: s.db.prepare('SELECT idx FROM seat_reseats').all().map((r) => r.idx), owed: s.owed() }, { ready: true, rows: [5], owed: [] });
});

/** A seat holding `n` rounds long over and their certificates, none written in yet. */
function manyOwed(n, roles = ['settlement']) {
  const s = seat();
  s.start();
  s.db.exec('BEGIN');
  const rids = Array.from({ length: n }, (_, i) => s.round(i - 40 * DAY));
  for (const rid of rids) for (const role of roles) s.keepOnly(rid, A, role);
  s.db.exec('COMMIT');
  return { s, missing: () => rids.filter((rid) => !s.seatedIn(rid)).length };
}

test('#5530 more certificates owed than one page holds: one start writes them all in', async () => {
  const { s, missing } = manyOwed(INDEX_PAGE + 1, ['game', 'settlement']);
  await s.restart();
  assert.deepEqual({ missing: missing(), owed: s.owed().length }, { missing: 0, owed: 0 });
});

test('#5530 the rows of a page cannot be ended: the later pages are written in all the same, and the rows go at the next start', async () => {
  const { s, missing } = manyOwed(INDEX_PAGE + 1);
  s.db.exec("CREATE TRIGGER full BEFORE DELETE ON seat_owed BEGIN SELECT RAISE(ABORT, 'disk full'); END");
  const agent = s.start();
  await agent.tick(); await agent.settled();
  assert.deepEqual({ missing: missing(), owed: s.owed().length, ready: await agent.reseatsReady() }, { missing: 0, owed: INDEX_PAGE + 1, ready: false });
  s.db.exec('DROP TRIGGER full');
  await s.restart();
  assert.equal(s.owed().length, 0);
});

test('#5530 the disk is full while an old store\'s table is filled: nothing of it is left, and the next start fills it whole', async () => {
  const { s, missing } = manyOwed(1000);
  s.db.exec('DROP TRIGGER seat_owed_kept; DROP TRIGGER seat_owed_replaced; DROP TABLE seat_owed; VACUUM');
  s.db.exec(`PRAGMA max_page_count = ${s.db.prepare('PRAGMA page_count').get().page_count + 4}`);
  assert.throws(() => s.start(), /full/);
  assert.deepEqual(s.db.prepare("SELECT name FROM sqlite_master WHERE name LIKE 'seat_owed%'").all(), []);
  s.db.exec('PRAGMA max_page_count = 1000000');
  await s.restart();
  assert.equal(missing(), 0);
});
