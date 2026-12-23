// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #6136: one or two dishonest seats cannot change what the arbitration service pays; it waits for an entry few seats list only where
// that entry could change the result, as a seat's table does. The service is run
// whole over the seven seats of a round that settled FINAL on a false run: C's claimed win, which took what A was owed (B lost).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { schnorr } from '@noble/curves/secp256k1.js';
import { sevenSignerNodes, object, wait, b32, WINDOW_MS, loaded, bedFrom, playFor, LOSER, GENESIS_HASH } from './window-fixture.js';
import { testNow } from './test-clock.js';
import { stubBitcoind, COINBASE } from './stub-bitcoind.js';
import { seatDoors } from './arbiter-seats-fixture.js';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';
import { parseTransaction } from '../../arena-protocol/src/tx.js';
import { decodeRoundContract, decodeEntryContract, encodeEntryContract, entryId } from '../../arena-protocol/src/contracts.js';
import { encodePlayerResult, decodePlayerResult, joinSignedResult, splitSignedResult, resultId } from '../../arena-protocol/src/result.js';
import { signFinalSig } from '../../arena-protocol/src/final-sig.js';
import { encodeSlashProof, encodeFraudProof, joinSlashEvidence, orderedResultIds, joinDoubleSlashEvidence, readEvidence, decodeFraudProof, fraudProofHash } from '../../arena-protocol/src/slash.js';
import { auditEligible } from '../../arena-protocol/src/auditor.js';
import { checkAddressAnnouncement, newerAnnouncement, endpointOf, dialEntryOf } from '../../arena-protocol/src/address-announcement.js';
import { peerEndpointRefusal } from '../src/address-book.js';
import { parseRoutes, routed } from '../src/fetch-routes.js';
import { auditRunMaxBytes } from '../../arena-protocol/src/audit-answers.js';
import * as arbiter from '../src/arbiter.js';
import { signAddressAnnouncement } from '../../arena-protocol/src/address-announcement.js';
import { windowsOf } from '../../arena-protocol/src/window.js';
import { deriveCensus } from '../../arena-protocol/src/census.js';
import { bondSetFor } from '../src/curve.js';
import { runId } from '../src/verdict.js';
import { ed25519 } from '@noble/curves/ed25519.js';
import { init, step } from '../../nextblock/src/sim.js';
import { hash as stateHash } from '../../nextblock/src/state.js';
import { CORE } from '../../nextblock/src/adapter.js';
import { seedWordForEntry } from '../../arena-protocol/src/seed.js';
import { batchId } from '../../arena-protocol/src/batch.js';
import { encodeCheckpoint, checkpointId, joinSigned, NO_PREVIOUS } from '../../arena-protocol/src/checkpoint.js';
import { encodeCheckpointReceipt, receiptId, joinSignedReceipt } from '../../arena-protocol/src/receipt.js';
import { encodeTranscript, decodeTranscript, transcriptHashFor } from '../../arena-protocol/src/transcript.js';
import { buildObjectionBundle } from '../src/objection-bundle.js';

// ARBITER_TOOL: the same cases against another copy of the service (the base of a change)
const TOOL = process.env.ARBITER_TOOL || fileURLToPath(new URL('../tools/arbiter.mjs', import.meta.url));
let w, rows, players, proofId, listing, allListed, doubled, puppet, view, contract, dir, runs = 0;
const proofs = new Map();   // proof name -> its bytes, off the holder

before(async () => {
  w = await sevenSignerNodes(WINDOW_MS, undefined, { finality: { everyMs: 100, rerunMs: 30000 }, endMs: testNow() + 4000, coinbase: COINBASE });
  w.sign('dissents', (r) => ({ outcome: 'DELIVERED', score: r.score + 1000 }));
  const eid = w.runs.dissents.eid, { rid } = w;
  contract = decodeRoundContract(new Uint8Array(w.holder.round.get(rid).contract));
  view = w.slot.chainWith(contract);
  // THE BONDS AS THE CHAIN NAMES THEM, before a proof names one: the service reads the accused's off its own census
  const byTxid = new Map(view.blocks.flatMap((b) => b.transactions.map((raw) => [toHex(parseTransaction(raw).txid), raw])));
  const census = deriveCensus(view, { contract, bond: bondSetFor('regtest'), resolve: (e) => { const raw = byTxid.get(toHex(e.txid)); return raw ? { transaction: raw } : null; } });
  for (const e of census.entries) w.adverts.set(toHex(e.pubkey), { nodePubkey: e.pubkey, bondTxid: e.txid, bondVout: e.vout });
  assert.equal((await object(w, eid)).status, 201);
  let stop = Date.now() + 8000;
  while (Date.now() < stop && !w.holder.round.reruns(rid, eid).some((r) => toHex(r.signerNodePubkey) === toHex(w.holder.round.pubkey))) await wait(50);
  w.rerunBy('dissents', 4);
  await w.finalNow('dissents');
  stop = Date.now() + 8000;
  while (Date.now() < stop && w.holder.round.slashProofs(rid, eid).length < 5) await wait(100);
  const base = `http://127.0.0.1:${w.holder.port}`;
  const list = await (await fetch(`${base}/slashes`)).json();
  allListed = [...list.slashes].sort((a, b) => (a.proof < b.proof ? -1 : 1));
  listing = allListed[0];
  proofId = listing.proof;
  const serve = async (id) => proofs.set(id, new Uint8Array(await (await fetch(`${base}/slash/${id}`)).arrayBuffer()));
  for (const x of allListed) await serve(x.proof);
  dir = mkdtempSync(join(tmpdir(), 'arbiter-6136-'));
  writeFileSync(join(dir, 'cookie'), 'u:p');

  const held = w.holder.round.results(rid, eid).map((r) => toHex(new Uint8Array(r.bytes)));
  const body = (hex) => decodePlayerResult(splitSignedResult(fromHex(hex)).body);
  const shape = body(held[0]);
  const signers = w.others.slice(0, 5);
  const final = (entry, result, by = signers) => by.map((secret) => toHex(signFinalSig({ roundId: rid, entryId: entryId(entry), runId: runId(result), signerPubkey: schnorr.getPublicKey(secret),
    signedAtMs: BigInt(windowsOf(contract).finalAfterMs) + 1000n }, (m) => schnorr.sign(m, secret))));
  const row = (entry, results, finals) => ({ id: toHex(entryId(entry)), entry: toHex(encodeEntryContract(entry)), results, reruns: [], finals });
  const real = new Uint8Array(w.holder.round.entry(eid)), C = decodeEntryContract(real);
  const other = (n) => ({ ...C, playerPubkey: schnorr.getPublicKey(b32(n)), stakeLockOutpoint: { txid: b32(n), outIdx: 0n }, feeLockOutpoint: { txid: b32(n), outIdx: 1n } });
  const settled = (entry, outcome, score, by = signers) => {
    const results = by.map((secret) => { const r = { ...shape, playerPubkey: entry.playerPubkey, outcome, score, transcriptHash: entry.playerPubkey, nodePubkey: schnorr.getPublicKey(secret) };
      return toHex(joinSignedResult(encodePlayerResult(r), schnorr.sign(resultId(r), secret))); });
    return row(entry, results, final(entry, body(results[0]), by));
  };
  const A = other(0x11), B = other(0x22);
  // a second entry of the winner whose id sorts before the first one's, so which of them a table names does not turn on this run's ids
  let A2; for (let n = 0n; !A2 || toHex(entryId(A2)) > toHex(entryId(A)); n++) A2 = { ...A, stakeLockOutpoint: { txid: b32(0x12), outIdx: n }, feeLockOutpoint: { txid: b32(0x12), outIdx: 1n } };
  const falseRun = held.map(body).find((r) => r.outcome === 'DELIVERED');
  rows = { A: settled(A, 'DELIVERED', contract.minScore + 10), B: settled(B, 'FAILED', 0), C: row(C, held, final(C, falseRun)) };
  rows.A2 = settled(A2, 'DELIVERED', contract.minScore + 9);   // a second run of the winner, signed as the first
  // a stranger's entry with a large stake, its result and FINAL signed by the two dishonest seats' own keys and no other
  const stranger = (n) => settled({ ...other(n), stakeMsat: 100_000_000n }, 'DELIVERED', contract.minScore + 50, w.others.slice(0, 2));
  rows.stranger = stranger(0xee);
  rows.stranger2 = stranger(0xef);
  rows.D = settled(other(0x33), 'DELIVERED', contract.minScore + 3);   // a loser nobody else lists: with no FINAL shown it is a run five signed
  players = Object.fromEntries([['A', A], ['B', B], ['C', C]].map(([name, e]) => [toHex(e.playerPubkey), name]));

  // AN OFFENCE THAT PAYS NO PLAYER: a sixth signer signed two results about one transcript (5A.3 row 1)
  const twice = w.others[5], key = schnorr.getPublicKey(twice), advert = w.adverts.get(toHex(key));
  const one = { ...shape, nodePubkey: key }, two = { ...one, score: one.score + 7 };
  const signed = (r) => joinSignedResult(encodePlayerResult(r), schnorr.sign(resultId(r), twice));
  const { named, other: second } = orderedResultIds(resultId(one), resultId(two));
  const [low, high] = toHex(resultId(one)) === toHex(named) ? [one, two] : [two, one];
  const record = joinDoubleSlashEvidence(encodeSlashProof({ roundId: rid, playerPubkey: one.playerPubkey, nodePubkey: key, transcriptHash: second, signedResultId: named, bondTxid: advert.bondTxid, bondVout: advert.bondVout }), signed(low), signed(high));
  w.holder.round.putDoubleResult(rid, eid, key, signed(one), signed(two));
  const filed = w.holder.round.fraudProof(rid, null, record);
  assert.equal(w.holder.round.fileDoubleResult(rid, eid, key, filed.id, record), 1);
  doubled = toHex(filed.id);
  await serve(doubled);

  // THE SAME SIGNER'S PROOF AGAINST ITSELF, for a player of its own no seat lists: its receipt, its false result, the puppet's objection
  const session = ed25519.utils.randomSecretKey();
  const Z = { ...other(0x77), sessionPubkey: ed25519.getPublicKey(session), joinTick: 0 }, zid = entryId(Z);
  const seed = w.slot.randomnessFor({ contract }).hash, who = { ...LOSER, key: Z.playerPubkey }, { words } = playFor(who, seed);
  const input = { roundId: rid, entryId: zid, previousHash: GENESIS_HASH, firstTick: 0, ticks: Array.from({ length: who.ticks }, (_, i) => words(i)), liquidations: [], loads: bedFrom(0) };
  const run = loaded(init(seedWordForEntry(Z, seed)));
  for (let i = 0; i < who.ticks; i++) step(run, ...words(i));
  const mark = { roundId: rid, entryId: zid, tick: who.ticks, stateHash: fromHex(stateHash(run)), inputChainHash: batchId(input), previousHash: NO_PREVIOUS, sessionPubkey: Z.sessionPubkey };
  const receipt = { checkpointId: checkpointId(mark), receivedAtMs: 1234n, nodePubkey: key };
  const receipts = joinSignedReceipt(encodeCheckpointReceipt(receipt), schnorr.sign(receiptId(receipt), twice));
  const transcript = encodeTranscript({ roundId: rid, entryId: zid, batches: [input], marks: [joinSigned(encodeCheckpoint(mark), ed25519.sign(checkpointId(mark), session))] });
  const transcriptHash = transcriptHashFor(decodeTranscript(transcript), contract.protocolVersion);
  const lie = { ...shape, playerPubkey: Z.playerPubkey, transcriptHash, nodePubkey: key, outcome: 'DELIVERED', score: 1234 };
  const replayed = CORE.result(run);
  const { bundle } = await buildObjectionBundle({ base: '', roundId: rid, entryId: zid, signedRunId: runId(lie), playerPubkey: Z.playerPubkey,
    claimed: { outcome: replayed.outcome || 'FAILED', score: replayed.score || 0 }, transcript, receipts, protocolVersion: contract.protocolVersion });
  const evidence = joinSlashEvidence(encodeSlashProof({ roundId: rid, playerPubkey: Z.playerPubkey, nodePubkey: key, transcriptHash, signedResultId: resultId(lie), bondTxid: advert.bondTxid, bondVout: advert.bondVout }),
    signed(lie));
  const bytes = encodeFraudProof({ evidence, contract: new Uint8Array(w.holder.round.get(rid).contract), entry: encodeEntryContract(Z), bundle });
  puppet = toHex(fraudProofHash(bytes));
  proofs.set(puppet, bytes);
});
after(async () => { await w.close(); rmSync(dir, { recursive: true, force: true }); });

const honestRows = () => [rows.A, rows.B, rows.C];
const json = (value) => [200, JSON.stringify(value)];

/**
 * The service run once. `lies[i]` overrides seat i's doors: rows (its GET /audit-run entries), audit, slashes, proof, announcements
 * (each the whole [status, body], null for no answer).
 */
async function service(lies = {}, { slashes = { slashes: [listing] }, name = proofId, handled = {}, aliases = () => [], routes = () => [], spent = false, every = false } = {}) {
  const doors = await seatDoors(w, async (i, path, announcements) => {
    const lie = lies[i] || {};
    if (path === '/slashes') return 'slashes' in lie ? lie.slashes : json(slashes);
    if (path.startsWith('/slash/') && proofs.has(path.slice(7))) return 'proof' in lie ? lie.proof : [200, Buffer.from(proofs.get(path.slice(7)))];
    if (path === '/address-announcements') return 'announcements' in lie ? lie.announcements : json({ announcements });
    if (path.startsWith('/audit-run')) return 'audit' in lie ? lie.audit : json({ entries: lie.rows ? lie.rows(honestRows()) : honestRows() });
    return [404, ''];
  });
  // a bond large enough that no loss here is cut to it
  const chain = await stubBitcoind(view, view.firstHeight + 20, Math.floor(Number(contract.committeeTimeMs) / 1000), { unspentSats: 1_000_000n, spent });
  const state = join(dir, `state-${runs++}.json`);
  writeFileSync(state, JSON.stringify({ handled }));
  try {
    const ran = await new Promise((done) => execFile(process.execPath, [TOOL, '--once'], { timeout: 90000, env: { ...process.env, ARENA_ARBITER_NETWORK: 'regtest', ARENA_ARBITER_SEATS: [...doors.bases, ...aliases(doors.bases)].join(','),
      ARENA_BITCOIND_URL: chain.url, ARENA_BITCOIND_COOKIE: join(dir, 'cookie'), ARENA_ARBITER_PORT: '0', ARENA_ARBITER_STATE: state, ARENA_ARBITER_LOOKBACK: '20', ARENA_ROUTE_MAP: routes(doors.bases).join(','),
      ARENA_APPS: new URL('../../nextblock/plugin/nextblock.js', import.meta.url).href } }, (err, out, errOut) => done({ err, out: String(out), errOut: String(errOut) })));
    assert.equal(ran.err, null, `${ran.out}\n${ran.errOut}`);
    const all = JSON.parse(readFileSync(state, 'utf8')).handled;
    if (every) {
      const posted = Object.values(all).filter((v) => v.posted), rowsPaid = posted.flatMap((v) => v.players);
      assert.equal(chain.sent.length, posted.length, ran.out);
      const paid = {};
      for (const p of rowsPaid) paid[players[p.key]] = (paid[players[p.key]] || 0) + Number(p.msat);
      return { slashed: posted.length, paid };
    }
    const kept = all[name];
    if (!chain.sent.length) {
      // a spent bond is the one end that closes a proof with nothing posted
      if (spent) return { closed: kept?.why || ran.out };
      assert.equal(kept, undefined, `a proof that posted nothing is closed:\n${ran.out}`);
      return { why: ran.out.split('\n').find((l) => l.includes('"why"')) || ran.out };
    }
    assert.equal(chain.sent.length, 1, ran.out);
    const tx = parseTransaction(fromHex(chain.sent[0]));
    return {
      paid: Object.fromEntries(kept.players.map((p) => [players[p.key], Number(p.msat)]).sort()),
      // THE TRANSACTION LESS ITS SIGNATURES, which are made with fresh randomness each run
      tx: JSON.stringify([tx.inputs.map((x) => [toHex(x.previousTxid), x.previousVout, x.sequence]), tx.outputs.map((o) => [String(o.value), toHex(o.script)]), tx.locktime]),
      kept: { entry: kept.entry, node: kept.node, round: kept.round, offence: kept.offence, escrowSats: kept.escrowSats, players: kept.players.map((p) => JSON.stringify(p)).sort() },
    };
  } finally { await chain.close(); await doors.close(); }
}

// each run is a process that mostly waits on the doors: six side by side
let running = 0; const queue = [];
const pooled = async (run) => {
  while (running >= 6) await new Promise((r) => queue.push(r));
  running++;
  try { return await run(); } finally { running--; queue.shift()?.(); }
};
const dishonest = (f, lie) => Object.fromEntries(Array.from({ length: f }, (_, i) => [i, lie]));
let honestRun;
const honest = () => (honestRun ||= pooled(() => service()));

const madeUp = (row, player) => {
  const entry = { ...decodeEntryContract(fromHex(row.entry)), joinTick: 77 + player };
  return { ...row, id: toHex(entryId(entry)), entry: toHex(encodeEntryContract(entry)), finals: [] };
};
/** The ways a seat can answer GET /audit-run falsely: none of them changes what is paid, or holds it up. */
const FORMS = {
  'the winner left out': { rows: (r) => r.filter((x) => x !== rows.A) },
  'a losing entry left out': { rows: (r) => r.filter((x) => x !== rows.B) },
  'a losing entry listed twice': { rows: (r) => [...r, rows.B] },
  'a made-up entry of the loser': { rows: (r) => [...r, madeUp(rows.B, 1)] },
  'a made-up entry of the winner': { rows: (r) => [...r, madeUp(rows.A, 2)] },
  'every entry left out': { rows: () => [] },
  'a made-up entry of a stranger, signed by two': { rows: (r) => [...r, rows.stranger] },
  'entries of the wrong type': { rows: (r) => r.map((x) => ({ ...x, results: ['zz'] })) },
  'entry bytes that are no entry': { rows: (r) => r.map((x) => ({ ...x, entry: '00' })) },
  'no JSON': { audit: [200, '{'] },
  'no answer': { audit: [503, ''] },
  'a slow answer': { audit: null },
};

test('the honest round: the winner is paid what the false run took, and 1 to 3 silent seats change nothing', { concurrency: true, timeout: 120000 }, async (t) => {
  const want = await honest();
  assert.deepEqual(want.paid, { A: 190000 }, want.why);
  for (const f of [1, 2, 3]) await t.test(`${f} silent`, async () => {
    const got = await pooled(() => service(dishonest(f, { audit: [503, ''] })));
    assert.deepEqual(got, want);
  });
});

// two tests, one after the other: each form waits for a place in `pooled` on its own clock, and 24 at once ran out of it on a slow machine
for (const [f, title] of [[1, 'one dishonest seat of seven: the honest amounts'], [2, 'two dishonest seats of seven: the honest amounts']]) {
  test(title, { concurrency: true, timeout: 120000 }, async (t) => {
    const want = await honest();
    await Promise.all(Object.entries(FORMS).map(([form, lie]) => t.test(`${f}: ${form}`, async () => {
      const got = await pooled(() => service(dishonest(f, lie)));
      t.diagnostic(`${f} dishonest, ${form}: ${got.paid ? JSON.stringify(got.paid) : 'waits'}`);
      assert.deepEqual(got, want);
    })));
  });
}

test('an entry few seats list that could change the result is waited for, and the log says why it could', { concurrency: true, timeout: 120000 }, async (t) => {
  const bare = { ...rows.C, results: [], finals: [] };
  const ask = (holds, lacks, handled) => pooled(() => service(Object.fromEntries(Array.from({ length: 7 }, (_, i) => [i, { rows: () => (i < 2 ? holds : lacks) }])), { handled }));
  await t.test('it has a run five signed', async () => {
    const run = { ...rows.A2, finals: [] };
    const got = await ask([...honestRows(), run], honestRows());
    assert.match(got.why || JSON.stringify(got), new RegExp(`entry ${run.id.slice(0, 16)}: 2 seats list it, 4 are needed.*; it could matter: it has a run`));
  });
  await t.test('the table is another one with it', async () => {
    const got = await ask([rows.A, rows.B, bare], [rows.A, rows.B]);
    assert.match(got.why || JSON.stringify(got), new RegExp(`entry ${bare.id.slice(0, 16)}: 2 seats list it.*; it could matter: the table is another one`));
  });
  await t.test('it has a run, after a slash of the round corrected the false run', async () => {
    const earlier = { round: toHex(w.rid), posted: 'ab'.repeat(32), done: true, settled: true, players: [], truth: [{ key: toHex(decodeEntryContract(fromHex(rows.C.entry)).playerPubkey), outcome: 'FAILED', score: 0 }] };
    const run = { ...rows.A2, finals: [] };
    const got = await ask([...honestRows(), run], honestRows(), { ['00'.repeat(32)]: earlier });
    assert.match(got.why || JSON.stringify(got), new RegExp(`entry ${run.id.slice(0, 16)}: 2 seats list it.*; it could matter: it has a run \\(${run.id.slice(0, 16)}\\)`));
  });
  // the log names every entry the wait is for, not the one its first words are about
  const names = (why, reason, ids) => { const said = why.split('; it could matter: ')[1] || why; assert.ok(said.startsWith(reason), why); for (const id of ids) assert.ok(said.includes(id.slice(0, 16)), why); };
  await t.test('two have a run', async () => {
    const two = [{ ...rows.A2, finals: [] }, { ...rows.D, finals: [] }];
    const got = await ask([...honestRows(), ...two], honestRows());
    names(got.why || JSON.stringify(got), 'it has a run', two.map((x) => x.id));
  });
  await t.test('the table is another one with two', async () => {
    const two = [bare, { ...madeUp(rows.C, 6), results: [] }];
    const got = await ask([rows.A, rows.B, ...two], [rows.A, rows.B]);
    names(got.why || JSON.stringify(got), 'the table is another one', two.map((x) => x.id));
  });
});

test('five false signers and one made-up entry: every one of the five bonds is slashed, and the winner gets the loss once', { concurrency: true, timeout: 400000 }, async (t) => {
  const forms = { 'of a stranger': [rows.stranger], 'of the loser': [madeUp(rows.B, 1)], 'of the winner': [madeUp(rows.A, 2)], 'two of strangers, signed by two': [rows.stranger, rows.stranger2] };
  const five = (more) => pooled(() => service(dishonest(2, { rows: (r) => [...r, ...more] }), { slashes: { slashes: allListed }, every: true }));
  assert.equal(allListed.length, 5);
  await Promise.all(Object.entries(forms).map(([form, more]) => t.test(form, async () => {
    const got = await five(more);
    assert.deepEqual([got.slashed, got.paid], [5, { A: 190000 }]);
  })));
});

test('of a winner\'s two entries with a run, the payout names the one a seat\'s table names', { timeout: 120000 }, async () => {
  const got = await pooled(() => service(dishonest(7, { rows: (r) => [...r, rows.A2] })));
  const row = got.kept?.players.map((p) => JSON.parse(p)).find((p) => players[p.key] === 'A');
  assert.equal(row?.entry, rows.A.id, got.why || JSON.stringify(got));
});

test('one seat that lists the proof and hands nothing usable beside it does not block it', { concurrency: true, timeout: 120000 }, async (t) => {
  const want = await honest();
  const listed = (over) => json({ slashes: [{ ...listing, ...over }] });
  const forged = () => json({ announcements: w.others.map((_, i) => ({ node: toHex(schnorr.getPublicKey(w.others[i])), endpoint: 'http://127.0.0.1:1/s0', atMs: Date.now() + 3600000, sig: '00'.repeat(64) })) });
  const stale = () => json({ announcements: [signAddressAnnouncement({ node: toHex(schnorr.getPublicKey(w.others[5])), endpoint: 'http://127.0.0.1:1/s6', atMs: 1 }, (m) => schnorr.sign(m, w.others[5]))] });
  const cases = {
    'no proof bytes': { proof: [404, ''] },
    'other bytes than the proof': { proof: [200, 'not that proof'] },
    'a slow proof': { proof: null },
    'a listing that is no list': { slashes: json({ slashes: 5 }) },
    'a listing of junk rows': { slashes: json({ slashes: [null, 7, { proof: 7 }, { proof: '../x' }], abandonedSlashes: [null, { proof: proofId, since: 1e9 }] }) },
    'a listing that is null': { slashes: [200, 'null'] },
    'another node, round and entry in the listing': { slashes: listed({ node: '11'.repeat(32), round: '22'.repeat(32), entry: '33'.repeat(32) }) },
    'the proof listed as two results': { slashes: json({ doubleSlashes: [listing] }) },
    'the proof listed as a false table': { slashes: json({ tableSlashes: [listing] }) },
    'announcements that are no list': { announcements: json({ announcements: 5 }) },
    'announcements nobody signed': { announcements: forged() },
    'an old announcement of an honest seat': { announcements: stale() },
  };
  await Promise.all(Object.entries(cases).map(([name, lie]) => t.test(name, async () => {
    assert.deepEqual(await pooled(() => service({ 0: lie })), want);
  })));
});

// ROWS OF EACH HOSTILE FORM IN FRONT OF THE TRUE PROOF: seat 0 names a made-up proof with a lower id and the true one, every other field of
// that form; seat 1 a row whose proof field is of it too
const HOSTILE = { 'an object with a toString of its own': { toString: 1, valueOf: 1 }, 'a number': 5, 'a long string': 'x'.repeat(100000), 'null': null };
const rowOf = (h, proof) => ({ proof, node: h, entry: h, round: h, proofRef: h, since: h });
const listingOf = (...list) => ({ slashes: json({ slashes: list, abandonedSlashes: list }) });
const hostile = (h, name) => ({ 0: listingOf(rowOf(h, '00'.repeat(32)), rowOf(h, name)), 1: listingOf(null, rowOf(h, h)) });

test('one listed row of a hostile form neither stops the pass nor blocks the true proof behind it', { concurrency: true, timeout: 120000 }, async (t) => {
  const want = await honest();
  await Promise.all(Object.entries(HOSTILE).map(([form, h]) => t.test(form, async () => {
    assert.deepEqual(await pooled(() => service(hostile(h, proofId))), want);
  })));
});

test('a seat whose answer is a redirect, or larger than any honest one, is not heard', { concurrency: true, timeout: 120000 }, async (t) => {
  const silent = dishonest(3, { audit: [503, ''] });
  const cases = { 'a redirect to a seat that answers': [302, '', { location: '/s4/audit-run' }],
    'the honest entries, padded past the largest honest answer': json({ entries: honestRows(), pad: 'x'.repeat(auditRunMaxBytes(9)) }) };
  for (const [name, audit] of Object.entries(cases)) await t.test(name, async () => {
    const got = await pooled(() => service({ ...silent, 3: { audit } }));
    assert.match(got.why || JSON.stringify(got), /3 of the round's seats answer with its entries, 4 are needed/);
  });
});

test('a seat is heard where this machine routes its census address, and a moved seat where it says it is', { concurrency: true, timeout: 120000 }, async (t) => {
  const want = await honest();
  const all = (announcements) => Object.fromEntries(Array.from({ length: 7 }, (_, i) => [i, { announcements: json({ announcements }) }]));
  await t.test('ARENA_ROUTE_MAP routes each census address', async () => {
    const routes = (bases) => bases.map((b, i) => `http://${i ? `node${i}` : `127.0.0.1:${w.holder.port}`}=${b}`);
    assert.deepEqual(await pooled(() => service(all([]), { routes })), want);
  });
  await t.test('six seats moved and signed their new address', async () => {
    const moved = w.others.map((secret, i) => signAddressAnnouncement({ node: toHex(schnorr.getPublicKey(secret)), endpoint: `ws://moved${i + 1}`, atMs: Date.now() }, (m) => schnorr.sign(m, secret)));
    // the seventh, which moved nowhere, stays at its census address, here the holder's: routed to its stub seat
    const routes = (bases) => [`http://127.0.0.1:${w.holder.port}=${bases[0]}`, ...bases.slice(1).map((b, i) => `http://moved${i + 1}=${b}`)];
    assert.deepEqual(await pooled(() => service(all(moved), { routes })), want);
  });
});

test('a second entry of the winner that has no run changes nothing, although its id sorts first', { timeout: 120000 }, async () => {
  let second;
  for (let n = 1; !second || second.id > rows.C.id; n++) second = { ...madeUp(rows.C, n), results: [] };
  const want = await honest();
  const got = await pooled(() => service(dishonest(7, { rows: (r) => [...r, second] })));
  assert.deepEqual(got, want);
});

test('a round every node answers with no entry is said by name and waits as with one seat\'s empty list; one silent node, and it is too few', { concurrency: true, timeout: 120000 }, async (t) => {
  const none = dishonest(7, { rows: () => [] });
  await t.test('all seven answer and none lists an entry', async () => {
    const got = await pooled(() => service(none));
    assert.match(got.why || JSON.stringify(got), /every node drawn for the round answers and none lists an entry: that proof names a player the round has no entry for/);
  });
  await t.test('six answer so and one is silent', async () => {
    const got = await pooled(() => service({ ...none, 6: { audit: [503, ''] } }));
    assert.match(got.why || JSON.stringify(got), /0 of the round's seats answer with its entries, 4 are needed/);
  });
});

test('a proof whose bond is spent already is closed with no node answering', { timeout: 120000 }, async () => {
  const got = await pooled(() => service(dishonest(7, { audit: [503, ''] }), { spent: true }));
  assert.equal(got.closed, 'the bond is spent already');
});

test('too few seats answer: the service waits and says how many are missing', { concurrency: true, timeout: 120000 }, async (t) => {
  const silent = (f) => dishonest(f, { audit: [503, ''] });
  await t.test('three of seven answer', async () => {
    const got = await pooled(() => service(silent(4)));
    assert.match(got.why || JSON.stringify(got), /3 of the round's seats answer with its entries, 4 are needed/);
  });
  await t.test('nobody answers', async () => {
    const got = await pooled(() => service(silent(7)));
    assert.match(got.why || JSON.stringify(got), /0 of the round's seats answer with its entries, 4 are needed/);
  });
  await t.test('three answer, one of them listed at three more addresses', async () => {
    const aliases = ([first]) => ['localhost', '127.1', '[::ffff:127.0.0.1]'].map((host) => first.replace('127.0.0.1', host));
    const got = await pooled(() => service(silent(4), { aliases }));
    assert.match(got.why || JSON.stringify(got), /3 of the round's seats answer with its entries, 4 are needed/);
  });
  await t.test('nobody is announced: only the node whose census address answers is heard', async () => {
    const got = await pooled(() => service(dishonest(7, { announcements: json({ announcements: [] }) })));
    assert.match(got.why || JSON.stringify(got), /1 of the round's seats answer with its entries, 4 are needed/);
  });
  await t.test('one seat answers, with entries it made up', async () => {
    const got = await pooled(() => service({ ...silent(7), 0: { rows: (r) => [...r, madeUp(rows.A, 2)] } }));
    assert.match(got.why || JSON.stringify(got), /1 of the round's seats answer with its entries, 4 are needed/);
  });
});

test('an offence that pays no player does not wait for an entry few seats list, until an earlier correction of the round makes it pay', { concurrency: true, timeout: 120000 }, async (t) => {
  const lie = { rows: (r) => [...r, madeUp(rows.A, 2)] };
  const ask = (handled) => pooled(() => service({ 0: lie }, { slashes: { doubleSlashes: [{ ...listing, proof: doubled }] }, name: doubled, handled }));
  await t.test('no node answers how the round settled: it is posted all the same', async () => {
    const got = await pooled(() => service(dishonest(7, { audit: [503, ''] }), { slashes: { doubleSlashes: [{ ...listing, proof: doubled }] }, name: doubled }));
    assert.deepEqual([got.paid, got.kept?.offence], [{}, 'TWO_RESULTS'], got.why);
  });
  await t.test('two results of one signer: its bond goes to the reserves', async () => {
    const got = await ask({});
    assert.deepEqual([got.paid, got.kept?.offence], [{}, 'TWO_RESULTS'], got.why);
  });
  await t.test('the same, its entry listed as an object by the seat heard first', async () => {
    const got = await pooled(() => service({ 0: { slashes: json({ doubleSlashes: [{ ...listing, proof: doubled, entry: { toString: 1, valueOf: 1 } }] }) } },
      { slashes: { doubleSlashes: [{ ...listing, proof: doubled }] }, name: doubled }));
    assert.deepEqual([got.paid, got.kept?.offence, got.kept?.entry], [{}, 'TWO_RESULTS', null], got.why);
  });
  const corrected = () => ({ ['00'.repeat(32)]: { round: toHex(w.rid), posted: 'ab'.repeat(32), done: true, settled: true, players: [], truth: [{ key: toHex(decodeEntryContract(fromHex(rows.B.entry)).playerPubkey), outcome: 'DELIVERED', score: contract.minScore + 2000 }] } });
  await t.test('after a correction it pays, and the made-up entry changes nothing', async () => {
    const [got, want] = [await ask(corrected()), await pooled(() => service({}, { slashes: { doubleSlashes: [{ ...listing, proof: doubled }] }, name: doubled, handled: corrected() }))];
    assert.ok(want.paid?.B > 0, JSON.stringify(want));
    assert.deepEqual(got.paid, want.paid, got.why);
  });
  await t.test('after a correction an entry with a run is waited for, and no table takes it in', async () => {
    const run = { ...rows.A2, finals: [] };
    const got = await pooled(() => service({ 0: { rows: (r) => [...r, run] } }, { slashes: { doubleSlashes: [{ ...listing, proof: doubled }] }, name: doubled, handled: corrected() }));
    assert.match(got.why || JSON.stringify(got), /1 seats list it, 4 are needed.*; it could matter: it has a run/);
  });
});

test('an offence that pays no player is posted although its node made a proof for a puppet player, which waits', { concurrency: true, timeout: 120000 }, async (t) => {
  const waiting = { ...listing, proof: puppet }, pair = { ...listing, proof: doubled };
  await t.test('the puppet proof is judged and waits', async () => {
    const got = await pooled(() => service({}, { slashes: { slashes: [waiting] }, name: puppet }));
    assert.match(got.why || JSON.stringify(got), /names a player the round has no entry for/);
  });
  await t.test('one seat lists it beside the two results', async () => {
    const lie = { slashes: json({ slashes: [waiting], doubleSlashes: [pair] }) };
    const got = await pooled(() => service({ 0: lie }, { slashes: { doubleSlashes: [pair] }, name: doubled }));
    assert.deepEqual([got.paid, got.kept?.offence], [{}, 'TWO_RESULTS'], got.why);
  });
});

// THE READING ALONE, cut from the service, for a draw the seven-node census cannot make: nine drawn, seven seated. An AUDIT's proof, whose
// round is read before the judge
const source = readFileSync(TOOL, 'utf8');
const reading = source.slice(source.indexOf('async function announcedFor('), source.indexOf('// WHERE A SLASH\'S RESERVES MAY GO'));
/** `handle` over nine drawn nodes, the last two reserves with no entry; `answers(i)` node i's /audit-run entries, null none. */
async function judged(kind, answers, { endpoint = (i) => `ws://node${i}`, accused = 0, over = {} } = {}) {
  const secrets = Array.from({ length: 9 }, (_, i) => b32(0x40 + i)), keys = secrets.map((s) => schnorr.getPublicKey(s));
  const census = keys.map((pubkey, i) => ({ pubkey, nodeSigned: false, roles: ['audit'], bondSats: 100000n, operatorId: `o${i}`, txid: b32(i), vout: 0, advert: { endpoint: endpoint(i) } }));
  const { rid } = w, asked = [];
  let eligible = null;
  const env = { ...arbiter, toHex, fromHex, decodeFraudProof: () => ({ evidence: null, contract: null, entry: new Uint8Array(0), bundle: null }), fraudProofHash: () => b32(1),
    readEvidence: () => ({ kind, proof: { nodePubkey: keys[accused], roundId: rid, entryId: b32(2), playerPubkey: b32(3) } }), decodeRoundContract: () => ({ ...contract, censusRoot: b32(4) }), roundIdOf: () => rid,
    decodeEntryContract, entryIdOf: entryId, seats: ['http://configured'], network: 'regtest', verifySig: () => false, checkAddressAnnouncement, newerAnnouncement, endpointOf, dialEntryOf, peerEndpointRefusal,
    get: async (url) => {
      if (url.endsWith('/address-announcements')) return { announcements: [] };
      if (url.includes('/slash/')) return new Uint8Array(1);
      throw new Error(`nothing at ${url}`);
    },
    auditRunFetch: () => async (url) => {
      asked.push(url.split('?')[0]);
      const entries = answers(Number(/node(\d)/.exec(url)[1]));
      if (!entries) throw new Error('no answer');
      return { ok: true, json: async () => ({ entries }) };
    },
    parseRoutes, routed, env: {}, fetch: null,
    censusAt: async () => ({ ok: true, root: b32(4), entries: census, tip: 10, view: { blocks: [], firstHeight: 0 } }), blocksOver: async () => ({ blocks: [], firstHeight: 0 }), rpc: async () => ({ value: 0.001, scriptPubKey: { hex: '00' } }), LOOKBACK: 1, cache: null,
    beaconFromChain: () => ({ ok: true, hash: b32(5) }), committeeSeedFromBeacon: () => ({ ok: true, seed: b32(5) }), drawCommittee: () => census, slotsForRole: () => 7,
    coreForRound: () => null, hostedPlugins: () => [], loadApps: async () => [], windowsOf: () => ({ finalAfterMs: 0 }), auditEligible, auditVrf: null,
    judgeProof: async () => ({ slashed: false, why: 'judged' }),
    judgeAuditProof: async (x) => { eligible = x.eligible; return { slashed: false, why: 'judged' }; }, ...over };
  const handle = new Function(...Object.keys(env), `${reading}\nreturn handle;`)(...Object.values(env));
  const got = await handle(toHex(b32(1)), new Map([['http://configured', { entry: '' }]])).catch((e) => ({ why: e.message }));
  return { why: got.why, asked: asked.sort(), eligible: eligible && [...eligible.keys()], keys: keys.map(toHex) };
}
const audited = () => [rows.A, rows.B, rows.C];

test('reserves are asked and hold nothing: a majority is of the seven seated, not the nine drawn', async () => {
  const some = (i) => (i >= 7 ? [] : i >= 4 ? null : audited());
  const got = await judged('audit', some);
  assert.equal(got.asked.length, 9);
  assert.doesNotMatch(got.why, /are needed/);
});

test('an address is asked as the census writes it, less a guardian path; one with a deeper path is not asked', async () => {
  const got = await judged('audit', () => null, { endpoint: (i) => (i === 0 ? 'wss://node0/guardian' : i === 1 ? 'ws://node1/a/b' : `ws://node${i}/`) });
  assert.deepEqual(got.asked, ['https://node0/audit-run', ...[2, 3, 4, 5, 6, 7, 8].map((i) => `http://node${i}/audit-run`)].sort());
});

test('an entry one seat makes up for the accused auditor does not take it out of the eligible set', async () => {
  const accused = 8, keyOf = schnorr.getPublicKey(b32(0x40 + accused));
  const own = { ...decodeEntryContract(fromHex(rows.A.entry)), playerPubkey: keyOf };
  const made = { id: toHex(entryId(own)), entry: toHex(encodeEntryContract(own)), results: [], reruns: [], finals: [] };
  const got = await judged('audit', (i) => (i >= 7 ? [] : i === 0 ? [...audited(), made] : audited()), { accused });
  assert.equal(got.why, 'not slashed: judged');
  assert.ok(got.eligible.includes(toHex(keyOf)));
});

test('an empty list from every node after an earlier correction of the round is waited on: no slash is built', async () => {
  let built = false;
  const earlier = { round: toHex(w.rid), posted: 'ab'.repeat(32), players: [], truth: [{ key: '11'.repeat(32), outcome: 'FAILED', score: 0 }] };
  // a false table, the offence that needs no entry: with none listed its slash would pay nobody
  const got = await judged('result', () => [], { over: { state: { handled: { earlier } }, judgeProof: async () => ({ slashed: true, offence: 'TABLE_IS_NOT_F' }),
    payoutRuleOfRound: () => ({ ok: true }), set: {}, PATH_B_FEE_SATS: 1n, buildSlash: () => { built = true; return { ok: false, why: 'built' }; } } });
  assert.deepEqual([built, /an earlier proof of the round corrected one/.test(got.why)], [false, true], got.why);
});
