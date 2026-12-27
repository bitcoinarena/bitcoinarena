// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// The arbitration service run whole over the seven seats of a round that settled FINAL on a false run: C's claimed win, which took what A was owed
// (B lost). Importing this file sets the round up before the tests and takes it down after them (kanban #6136).
import { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { stubBitcoind } from './stub-bitcoind.js';
import { seatDoors, falseRound } from './arbiter-seats-fixture.js';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';
import { parseTransaction } from '../../arena-protocol/src/tx.js';
import { decodeEntryContract, encodeEntryContract, entryId } from '../../arena-protocol/src/contracts.js';

// ARBITER_TOOL: the same cases against another copy of the service (the base of a change)
export const TOOL = process.env.ARBITER_TOOL || fileURLToPath(new URL('../tools/arbiter.mjs', import.meta.url));
export let w, rows, players, proofId, listing, allListed, doubled, puppet, contract;
let round, view, proofs, dir, runs = 0;

let ready;
const setUp = () => (ready ||= (async () => {
  round = await falseRound();
  ({ w, rows, players, allListed, view, contract, proofs } = round);
  listing = allListed[0];
  proofId = listing.proof;
  dir = mkdtempSync(join(tmpdir(), 'arbiter-6136-'));
  writeFileSync(join(dir, 'cookie'), 'u:p');
})());
before(setUp);
after(async () => { await w.close(); rmSync(dir, { recursive: true, force: true }); });

/** The two proofs that pay no player, filed by the sixth signer, whose results in the round are honest: a file that asks for them adds this to `before`. */
export async function fileMoreProofs() {
  await setUp();   // the two `before` hooks of a file do not wait for each other
  doubled = round.doubleOf(w.others[5]);
  puppet = await round.puppetOf(w.others[5]);
}

export const honestRows = () => [rows.A, rows.B, rows.C];
export const json = (value) => [200, JSON.stringify(value)];

/**
 * The service run once. `lies[i]` overrides seat i's doors: rows (its GET /audit-run entries), audit, slashes, proof, announcements
 * (each the whole [status, body], null for no answer).
 */
export async function service(lies = {}, { slashes = { slashes: [listing] }, name = proofId, handled = {}, aliases = () => [], routes = () => [], spent = false, every = false } = {}) {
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
    // `every`: five proofs in one run, 50 to 76 s on GitHub and over 90 s on its slow machines (kanban #7692)
    const ran = await new Promise((done) => execFile(process.execPath, [TOOL, '--once'], { timeout: every ? 300000 : 90000, env: { ...process.env, ARENA_ARBITER_NETWORK: 'regtest', ARENA_ARBITER_SEATS: [...doors.bases, ...aliases(doors.bases)].join(','),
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
export const pooled = async (run) => {
  while (running >= 6) await new Promise((r) => queue.push(r));
  running++;
  try { return await run(); } finally { running--; queue.shift()?.(); }
};
export const dishonest = (f, lie) => Object.fromEntries(Array.from({ length: f }, (_, i) => [i, lie]));
let honestRun;
/** The run with seven honest seats, which the others are compared to: the winner is paid what the false run took. */
export const honest = () => (honestRun ||= pooled(() => service()).then((got) => { assert.deepEqual(got.paid, { A: 190000 }, got.why); return got; }));

export const madeUp = (row, player) => {
  const entry = { ...decodeEntryContract(fromHex(row.entry)), joinTick: 77 + player };
  return { ...row, id: toHex(entryId(entry)), entry: toHex(encodeEntryContract(entry)), finals: [] };
};
